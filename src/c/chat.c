#include "chat.h"

#include "actions.h"
#include "card.h"
#include "chat_nav.h"
#include "eyes.h"
#include "flow.h"
#include "metrics.h"
#include "question.h"
#include "util.h"
#include "voice.h"

#define MIN_VISIBLE 12
#define FRAME_MS 80
#define HEIGHT_LIMIT 24000
#define ERROR_SIZE 96
#define REACTION_SIZE 16
#define HISTORY_LIMIT_MS (60 * 1000)
#define SAME_REPLY_S 15
// Menus need memory too, and so does a copy of the longest message, to draw it or show it in full.
#define MENU_RESERVE 1024
#define HEAP_RESERVE (TEXT_SIZE + MENU_RESERVE)

static Chat s_chat;
static ChatHandlers s_handlers;
static Layer* s_clip_layer;
static Layer* s_content_layer;
static Layer* s_button_layer;
static GBitmap* s_picture;
static AppTimer* s_frame_timer;
static AppTimer* s_history_timer;
static time_t s_last_reply;
static bool s_appeared;
static bool s_collapsed;
static bool s_loading;
static bool s_more;
static bool s_needs_setup;
static bool s_away;
static bool s_history_full;
static char s_error[ERROR_SIZE];
static char s_emoji[8];
static int s_frame;

// The Dot is typing, or your own message is being written down.
static bool prv_dots_shown(void) {
  if (s_away) return false;
  const State state = question_display();
  return state == StateTyping || state == StateFollowup || state == StateTranscribing;
}

bool chat_needs_setup(void) { return s_needs_setup; }

bool chat_away(void) { return s_away; }

static Receipt prv_receipt(void) {
  if (!s_chat.count) return ReceiptNone;
  const Message* last = &s_chat.messages[s_chat.count - 1];
  return last->mine ? question_receipt(last->number) : ReceiptNone;
}

static GRect prv_port(void) { return voice_port(scroll_view(&s_chat.scroll)); }

static bool prv_fits(const Message* message) {
  return !s_chat.count || (s_chat.count < MAX_MESSAGES &&
                           s_chat.layout.full_height + message->full_height + GAP <= HEIGHT_LIMIT);
}

// Select acts on the Dot's messages and the draft.
bool chat_selectable(int i) {
  return i == DRAFT ? s_chat.layout.new_shown : i >= 0 && !s_chat.messages[i].mine;
}

GRect chat_item_box(int i) { return i == DRAFT ? s_chat.layout.draft_box : s_chat.messages[i].box; }

// On screen once the chat rests, so a message still scrolling into view counts.
static bool prv_box_visible(GRect box) {
  const GRect port = prv_port();
  const int16_t top = scroll_rest(&s_chat.scroll) + port.origin.y;
  return box.origin.y + box.size.h >= top + MIN_VISIBLE &&
         box.origin.y + MIN_VISIBLE <= top + port.size.h;
}

bool chat_visible(int i) { return prv_box_visible(chat_item_box(i)); }

// The item picked last, or else the nearest message on screen.
int chat_selected(void) {
  if (chat_selectable(s_chat.picked) && chat_visible(s_chat.picked)) return s_chat.picked;
  const bool above =
      s_chat.picked >= 0 && chat_item_box(s_chat.picked).origin.y < scroll_rest(&s_chat.scroll);
  int selected = NONE;
  for (int i = 0; i < s_chat.count; i++) {
    if (s_chat.messages[i].mine || !chat_visible(i)) continue;
    selected = i;
    if (above) break;
  }
  return selected;
}

static void prv_update_button(void) {
  layer_set_hidden(s_button_layer,
                   voice_open() || (question_display() != StateFailed && chat_selected() == NONE));
}

bool chat_can_talk(void) {
  return s_chat.loaded && !s_needs_setup && !s_away && !voice_open() && !question_sending() &&
         question_display() != StateFailed;
}

static int prv_choice_count(int i) {
  return i >= 0 && s_chat.messages[i].card && chat_can_talk()
             ? card_choice_count(s_chat.messages[i].text)
             : 0;
}

GRect chat_choice_box(int i, int choice) {
  const Message* message = &s_chat.messages[i];
  return card_choice_box(page_still(message->home, scroll_rest(&s_chat.scroll)), message->text,
                         render_font(true), message->box.origin.y, choice);
}

// A round screen leaves out a suggested reply that it would cut off.
static bool prv_choice_visible(int i, int choice) {
  const GRect box = chat_choice_box(i, choice);
  return box.size.h && prv_box_visible(box);
}

// The suggested reply picked in the selected message. One scrolled off screen can't be sent.
int chat_choice(void) {
  if (s_chat.choice < 0 || chat_selected() != s_chat.picked ||
      s_chat.choice >= prv_choice_count(s_chat.picked)) {
    return NONE;
  }
  return prv_choice_visible(s_chat.picked, s_chat.choice) ? s_chat.choice : NONE;
}

static bool prv_drafting(void) { return voice_open() && s_chat.count; }

static EyesMood prv_mood(void) {
  if (s_away) return s_needs_setup ? EyesHidden : EyesShut;
  const Message* last = s_chat.count ? &s_chat.messages[s_chat.count - 1] : NULL;
  const bool answered = s_chat.loaded && !s_needs_setup && question_display() == StateIdle &&
                        last && (!last->mine || last->reaction);
  const bool writing = voice_open() || (s_chat.picked == DRAFT && chat_can_talk());
  return !answered ? EyesHidden : writing ? EyesAside : EyesCalm;
}

static bool prv_animating(void) {
  const int16_t end = s_chat.layout.end_y - scroll_rest(&s_chat.scroll);
  return s_appeared && (prv_dots_shown() || question_display() == StatePolling) &&
         end > -TYPING_HEIGHT && end < scroll_view(&s_chat.scroll).h + RECEIPT_HEIGHT;
}

static void prv_animate(void* context) {
  s_frame_timer = NULL;
  if (!prv_animating()) return;
  s_frame = (s_frame + 1) % FRAMES;
  layer_mark_dirty(s_content_layer);
  s_frame_timer = app_timer_register(FRAME_MS, prv_animate, NULL);
}

static void prv_start_animation(void) {
  if (!s_frame_timer) prv_animate(NULL);
}

// An app has only 2 KB of stack on Pebble 2 Duo, and the watch needs most of it to draw text. So
// the view stays out of the stack, and each call fills the same one again.
static ChatView* prv_view(void) {
  static ChatView view;
  view = (ChatView){
      .size = scroll_view(&s_chat.scroll),
      .port = prv_port(),
      .state = question_display(),
      .error = s_error,
      .emoji = s_emoji,
      .picture = s_picture,
      .frame = s_frame,
      .top = scroll_top(&s_chat.scroll),
      .rest = scroll_rest(&s_chat.scroll),
      .more = s_more,
      .loading = s_loading,
      .history_failed = s_chat.history_failed,
      .needs_setup = s_needs_setup,
      .away = s_away,
      .loaded = s_chat.loaded,
      .collapsed = s_collapsed,
      .receipt = prv_receipt(),
      .dots = prv_dots_shown(),
      .eyes = prv_mood() != EyesHidden,
      .new_message = chat_can_talk() && s_chat.picked == DRAFT,
      .listening = prv_drafting(),
  };
  return &view;
}

static void prv_place_eyes(void) {
  eyes_set(prv_mood(), render_eyes_origin(&s_chat.layout, prv_view()));
}

static void prv_draw_content(Layer* layer, GContext* ctx) {
  ChatView* view = prv_view();
  view->selected = voice_open() ? NONE : chat_selected();
  view->choice = chat_choice();
  render_chat(ctx, &s_chat.layout, s_chat.messages, s_chat.count, view);
  // They follow the edge of a round screen while it slides.
  prv_place_eyes();
}

static void prv_clip(void) {
  const int16_t top = prv_port().origin.y;
  layer_set_frame(s_clip_layer, GRect(0, top, PBL_DISPLAY_WIDTH, PBL_DISPLAY_HEIGHT - top));
  layer_set_bounds(s_clip_layer, GRect(0, -top, PBL_DISPLAY_WIDTH, PBL_DISPLAY_HEIGHT));
}

// Everything that depends on where the screen rests.
void chat_rested(void) {
  prv_place_eyes();
  prv_update_button();
  layer_mark_dirty(s_content_layer);
}

void chat_moved(void) {
  chat_rested();
  prv_start_animation();
}

// The message that has to stay still on screen when the others change size.
static int prv_anchor(void) {
  int anchor = NONE;
  for (int i = 0; i < s_chat.count; i++) {
    const GRect box = s_chat.messages[i].box;
    if (box.origin.y == UNPLACED) continue;
    anchor = i;
    if (box.origin.y + box.size.h > scroll_top(&s_chat.scroll)) break;
  }
  return anchor;
}

// Call this after any change. Messages remember where they were, so what you read stays in place.
// How far the layout moved what is on screen.
static int16_t prv_shift(Message* anchor, GRect old, int16_t top) {
  const GRect box = anchor->box;
  int16_t shift = box.origin.y - old.origin.y;
  // The start of a reply that got shorter is off the screen, so its end stays where it was.
  if (old.origin.y < top && box.size.h < old.size.h) {
    const int16_t shorter = old.size.h - box.size.h;
    shift -= shorter;
    if (anchor->left != NOT_SHOWN) anchor->left -= shorter;
  }
  return shift;
}

void chat_layout(void) {
  ChatView* view = prv_view();
  const int anchor = prv_anchor();
  const GRect old = anchor == NONE ? GRectZero : s_chat.messages[anchor].box;

  view->selected = voice_open() ? NONE : chat_selected();
  render_remember(s_chat.messages, s_chat.count, view);
  render_layout(&s_chat.layout, s_chat.messages, s_chat.count, view);
  layer_set_frame(s_content_layer, GRect(0, 0, view->size.w, s_chat.layout.height));
  scroll_resize(&s_chat.scroll, s_chat.layout.height);
  scroll_shift(&s_chat.scroll,
               anchor == NONE ? 0 : prv_shift(&s_chat.messages[anchor], old, view->top));
  nav_layout_changed();
  prv_clip();
  chat_rested();
  prv_start_animation();
}

static int prv_find(int32_t number) {
  for (int i = s_chat.count - 1; i >= 0 && number; i--) {
    if (s_chat.messages[i].number == number) return i;
  }
  return -1;
}

// Call this after changing the text of a message.
static void prv_text_changed(int i) {
  Message* message = &s_chat.messages[i];
  const Message old = *message;
  *message = render_measure(old.mine, old.text, old.number);
  message->text = old.text;
  message->reaction = old.reaction;
  message->time = old.time;
  // It keeps its place and height until the next layout, which starts from what is on screen.
  message->box.origin = old.box.origin;
  message->box.size.h = old.box.size.h;
  if (i == s_chat.picked) s_chat.choice = NONE;
}

static const char* prv_message_text(int32_t number) {
  const int index = prv_find(number);
  return index < 0 ? NULL : s_chat.messages[index].text;
}

static void prv_send_choice(int i, int choice) {
  const int32_t number = s_chat.messages[i].number;
  char* text = card_choice_text(s_chat.messages[i].text, choice);
  if (!text) return;
  card_remove_choices(s_chat.messages[i].text);
  prv_text_changed(i);
  s_handlers.reply(text, number);
  free(text);
}

void chat_open_selected(void) {
  const int selected = chat_selected();
  if (selected == NONE) return;
  const int choice = chat_choice();
  if (choice >= 0) {
    prv_send_choice(selected, choice);
  } else if (selected == DRAFT || !actions_found(&s_chat.messages[selected])) {
    s_handlers.listen(NULL, NULL);
  } else {
    actions_open(&s_chat.messages[selected], (MessageActions){
                                                 .text = prv_message_text,
                                                 .read_aloud = s_handlers.read_aloud,
                                             });
  }
}

static bool prv_contains(GRect box, int16_t y) {
  return y >= box.origin.y && y < box.origin.y + box.size.h;
}

static void prv_tapped(GPoint point) {
  if (voice_open()) {
    const GRect port = prv_port();
    if (point.y >= port.origin.y + port.size.h) s_handlers.select(NULL, NULL);
    return;
  }
  const int16_t y = point.y + scroll_top(&s_chat.scroll);
  if (chat_selectable(DRAFT) && prv_contains(s_chat.layout.draft_box, y)) {
    s_handlers.listen(NULL, NULL);
    return;
  }
  for (int i = 0; i < s_chat.count; i++) {
    if (!chat_selectable(i) || !chat_visible(i)) continue;
    if (!prv_contains(s_chat.messages[i].box, y)) continue;
    const Page page = page_at(scroll_rest(&s_chat.scroll));
    if (!render_shown(page, &s_chat.messages[i], i == chat_selected())) return;
    s_chat.picked = i;
    s_chat.choice = NONE;
    for (int choice = prv_choice_count(i) - 1; choice >= 0; choice--) {
      const GRect box = chat_choice_box(i, choice);
      if (prv_box_visible(box) && prv_contains(box, y)) {
        prv_send_choice(i, choice);
        return;
      }
    }
    chat_rested();
    if (actions_found(&s_chat.messages[i])) chat_open_selected();
    return;
  }
}

void chat_appear(Window* window) {
  s_appeared = true;
  scroll_appear(&s_chat.scroll);
  prv_start_animation();
}

void chat_disappear(Window* window) {
  s_appeared = false;
  scroll_disappear(&s_chat.scroll);
}

void chat_pick(int item) {
  s_chat.picked = item;
  s_chat.choice = NONE;
  if (item == DRAFT) s_collapsed = true;
  chat_layout();
}

void chat_collapse(void) {
  s_collapsed = true;
  chat_layout();
  nav_go(NavEnd);
}

void chat_refresh(void) { chat_layout(); }

bool chat_at_end(void) {
  return scroll_rest(&s_chat.scroll) + scroll_view(&s_chat.scroll).h >= s_chat.layout.end_y;
}

void chat_status_changed(void) {
  const State state = question_display();
  const bool at_end = chat_at_end();
  chat_layout();
  if (state == StateSending && s_chat.count) nav_go(NavSent);
  if (prv_dots_shown() && (at_end || state == StateTranscribing) &&
      !nav_reaches(s_chat.layout.bottom_y)) {
    nav_go(NavEnd);
  }
}

void chat_set_emoji(const char* emoji) {
  snprintf(s_emoji, sizeof(s_emoji), "%s", emoji);
  layer_mark_dirty(s_content_layer);
}

// Loaded only for the setup screen, to leave the memory to the messages.
static void prv_show_picture(bool show) {
  if (show && !s_picture) s_picture = gbitmap_create_with_resource(RESOURCE_ID_DOTS);
  if (!show && s_picture) {
    gbitmap_destroy(s_picture);
    s_picture = NULL;
  }
}

void chat_set_needs_setup(bool needs_setup) {
  s_needs_setup = needs_setup;
  prv_show_picture(needs_setup);
}

void chat_set_away(bool away) {
  const bool at_end = chat_at_end();
  s_away = away;
  chat_layout();
  if (away && at_end && !nav_reaches(s_chat.layout.bottom_y)) nav_go(NavEnd);
}

void chat_show_end(void) { nav_go(NavEnd); }

void chat_show_error(const char* error) {
  snprintf(s_error, sizeof(s_error), "%s.%s", error,
           s_needs_setup ? "" : "\nPress Select to try again.");
  chat_layout();
  nav_go(NavBottom);
}

// Everything that points at a message moves along with it.
static void prv_shift_items(int index, int by) {
  if (s_chat.picked >= index) s_chat.picked += by;
  nav_items_shifted(index, by);
}

static void prv_insert(int index, Message message) {
  memmove(s_chat.messages + index + 1, s_chat.messages + index,
          (s_chat.count - index) * sizeof(Message));
  s_chat.messages[index] = message;
  s_chat.count++;
  prv_shift_items(index, 1);
}

static void prv_free_message(Message* message) {
  free(message->text);
  free(message->reaction);
}

static void prv_remove(int index) {
  prv_free_message(&s_chat.messages[index]);
  s_chat.count--;
  memmove(s_chat.messages + index, s_chat.messages + index + 1,
          (s_chat.count - index) * sizeof(Message));
  if (s_chat.picked == index) s_chat.picked = NONE;
  prv_shift_items(index + 1, -1);
}

void chat_remove(int32_t number) {
  const int index = prv_find(number);
  if (index < 0) return;
  prv_remove(index);
  chat_layout();
}

// The watch keeps the newest messages, without gaps. So a message makes room for itself by removing
// older ones, and the message at index 0 can't.
static bool prv_remove_older(int* index) {
  if (!*index) return false;
  const Message* oldest = &s_chat.messages[0];
  s_chat.layout.full_height -= (oldest->mine ? oldest->box.size.h : oldest->full_height) + GAP;
  prv_remove(0);
  --*index;
  s_more = false;
  s_history_full = true;
  return true;
}

// The free memory that a text needs beside a number of other messages.
static size_t prv_needed(const char* text, int others) {
  const size_t size = strlen(text) + 1;
  if (others) return size + HEAP_RESERVE;
  // Another message may be open in full. The last one left needs only a menu and its own drawing.
  return size + MENU_RESERVE + (card_found(text) ? size : 0);
}

// The chat can already count the message that gets this text.
static char* prv_copy_text(const char* text, int* index, bool counted) {
  const size_t size = strlen(text) + 1;
  for (;;) {
    char* copy = heap_bytes_free() > prv_needed(text, s_chat.count - counted) ? malloc(size) : NULL;
    if (copy) return strcpy(copy, text);
    if (!prv_remove_older(index)) return NULL;
  }
}

static bool prv_add_message(int index, bool mine, const char* text, int32_t number, time_t time) {
  char* copy = prv_copy_text(text, &index, false);
  if (!copy) return false;
  // Measuring a card needs memory, so it comes after making room.
  Message message = render_measure(mine, copy, number);
  message.text = copy;
  message.time = time;
  while (!prv_fits(&message)) {
    if (prv_remove_older(&index)) continue;
    free(copy);
    return false;
  }
  prv_insert(index, message);
  return true;
}

// The old text makes room for the new one, but stays if that isn't enough.
static bool prv_replace_message(int i, const char* text) {
  const size_t old_size = strlen(s_chat.messages[i].text);
  while (heap_bytes_free() + old_size <= prv_needed(text, s_chat.count - 1)) {
    if (!prv_remove_older(&i)) return false;
  }
  free(s_chat.messages[i].text);
  s_chat.messages[i].text = NULL;
  char* copy = prv_copy_text(text, &i, true);
  if (!copy) {
    prv_remove(i);
    return false;
  }
  s_chat.messages[i].text = copy;
  prv_text_changed(i);
  return true;
}

void chat_clear(void) {
  while (s_chat.count) {
    prv_free_message(&s_chat.messages[--s_chat.count]);
  }
  s_chat.picked = NONE;
  nav_reset();
  s_chat.loaded = s_more = s_history_full = false;
  chat_layout();
}

void chat_show_history(bool mine, const char* text, int32_t number, time_t time, int32_t after) {
  const int old = prv_find(number);
  if (old >= 0) {
    prv_replace_message(old, text);
    chat_layout();
    return;
  }
  const int index = prv_find(after) + 1;
  if (!index && s_history_full) return;
  const bool follow = s_chat.loaded && index == s_chat.count && chat_at_end();
  const bool added = prv_add_message(index, mine, text, number, time);
  if (!added) s_history_full = true;
  chat_layout();
  if (added && follow) nav_go(NavNewest);
}

bool chat_add_question(const char* text, int32_t turn) {
  if (s_chat.picked == DRAFT) s_chat.picked = NONE;
  return prv_add_message(s_chat.count, true, text, -turn, time(NULL));
}

static void prv_history_timeout(void* context) {
  s_history_timer = NULL;
  s_loading = false;
  s_chat.history_failed = true;
  layer_mark_dirty(s_content_layer);
}

static void prv_end_loading(void) {
  cancel_timer(&s_history_timer);
  s_loading = false;
  layer_mark_dirty(s_content_layer);
}

void chat_finish_history(HistoryStatus status) {
  prv_end_loading();
  s_chat.history_failed = status == HistoryFailed;
  s_more = (status == HistoryMore || s_chat.history_failed) && !s_history_full &&
           s_chat.count < MAX_MESSAGES;
  const bool opening = !s_chat.loaded;
  if (opening) nav_opening();
  s_chat.loaded = true;
  chat_layout();
  if (opening) nav_opened();
}

void chat_load_older(void) {
  if ((!s_more && s_chat.loaded) || s_loading || s_history_full) return;
  s_loading = s_handlers.older();
  if (s_loading) {
    s_history_timer = app_timer_register(HISTORY_LIMIT_MS, prv_history_timeout, NULL);
    layer_mark_dirty(s_content_layer);
  }
}

ChatChange chat_store_reaction(int32_t number, const char* emoji) {
  const int i = prv_find(number);
  if (i < 0 || !s_chat.messages[i].mine || strlen(emoji) >= REACTION_SIZE) return ChatIgnored;
  Message* message = &s_chat.messages[i];
  const bool first = !message->reaction;
  if (!emoji[0]) {
    free(message->reaction);
    message->reaction = NULL;
    return first ? ChatIgnored : ChatUpdated;
  }
  if (first) message->reaction = malloc(REACTION_SIZE);
  if (!message->reaction) return ChatNoRoom;
  strcpy(message->reaction, emoji);
  return first ? ChatAdded : ChatUpdated;
}

ChatChange chat_store_latest(bool mine, const char* text, int32_t number, time_t sent, bool edit) {
  const int old = prv_find(number);
  if (old >= 0) return prv_replace_message(old, text) ? ChatUpdated : ChatNoRoom;
  // A failed allocation can leave an empty chat. Never append an edit below newer messages.
  if (edit && s_chat.count) return ChatIgnored;
  return prv_add_message(s_chat.count, mine, text, number, sent) ? ChatAdded : ChatNoRoom;
}

void chat_show_latest(bool mine, bool first, bool answer) {
  // Replies can come in several parts, which shouldn't interrupt reading the first.
  const bool more = !mine && !answer && time(NULL) - s_last_reply < SAME_REPLY_S;
  const bool scroll = first && (answer || chat_at_end() || (!more && nav_at_latest()));

  if (first && s_chat.picked == DRAFT) s_chat.picked = NONE;
  if (!mine) s_last_reply = time(NULL);
  if (first && !mine) s_collapsed = voice_open();
  chat_layout();
  if (scroll) {
    if (!mine) {
      s_chat.picked = s_chat.count - 1;
      s_chat.choice = NONE;
    }
    nav_go(NavNewest);
  }
  if (!mine && !voice_open()) {
    if (first && !more && !quiet_time_is_active()) vibes_short_pulse();
    light_enable_interaction();
  }
}

void chat_show_reaction(bool answer) {
  chat_layout();
  if (voice_open()) return;
  // Text that follows shows by itself only from the end of the chat.
  if (answer) nav_go(NavEnd);
  if (!quiet_time_is_active()) vibes_short_pulse();
  light_enable_interaction();
}

// Down enters a message's suggested replies, and Up leaves them again.
int chat_next_choice(int step) {
  const int selected = chat_selected();
  const int count = prv_choice_count(selected);
  const int current = chat_choice();
  if (current >= 0) return current + step < count ? current + step : NONE;
  for (int i = 0; step > 0 && i < count; i++) {
    if (prv_choice_visible(selected, i)) return i;
  }
  return NONE;
}

static void prv_scroll_click(ClickRecognizerRef recognizer, void* context) {
  nav_click(click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP ? -1 : 1);
}

static void prv_down_hold(ClickRecognizerRef recognizer, void* context) {
  if (chat_can_talk()) chat_pick(DRAFT);
  nav_go(NavBottom);
}

static void prv_click_config(void* context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, s_handlers.select);
  window_long_click_subscribe(BUTTON_ID_SELECT, 0, s_handlers.listen, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, s_handlers.back);
  window_single_repeating_click_subscribe(BUTTON_ID_UP, SCROLL_REPEAT_MS, prv_scroll_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_scroll_click);
  window_long_click_subscribe(BUTTON_ID_DOWN, 0, prv_down_hold, NULL);
}

static void prv_area_changing(GRect area, void* context) { nav_area_changing(area); }

void chat_load(Window* window, ChatHandlers handlers) {
  s_handlers = handlers;
  s_chat.picked = s_chat.choice = NONE;
  Layer* root = window_get_root_layer(window);
  const GSize size = layer_get_bounds(root).size;
  render_init(&s_chat.layout);

  s_clip_layer = layer_create(GRect(0, 0, size.w, size.h));
  layer_add_child(root, s_clip_layer);
  nav_load(&s_chat, window, s_clip_layer,
           (ScrollHandlers){.click_config = prv_click_config, .tapped = prv_tapped});

  s_content_layer = layer_create(GRectZero);
  layer_set_update_proc(s_content_layer, prv_draw_content);
  scroll_set_content(&s_chat.scroll, s_content_layer);
  eyes_load(s_content_layer);

  const GRect button = GRect(size.w - BUTTON_VISIBLE, size.h / 2 - BUTTON_RADIUS, BUTTON_VISIBLE,
                             2 * BUTTON_RADIUS + 1);
  s_button_layer = layer_create(button);
  layer_set_update_proc(s_button_layer, render_button);
  layer_add_child(root, s_button_layer);
  chat_layout();
  unobstructed_area_service_subscribe((UnobstructedAreaHandlers){.will_change = prv_area_changing},
                                      NULL);
}

void chat_unload(Window* window) {
  unobstructed_area_service_unsubscribe();
  cancel_timer(&s_frame_timer);
  prv_end_loading();
  animation_unschedule_all();
  eyes_unload();
  layer_destroy(s_button_layer);
  layer_destroy(s_content_layer);
  scroll_unload(&s_chat.scroll);
  layer_destroy(s_clip_layer);
  prv_show_picture(false);
  while (s_chat.count) {
    prv_free_message(&s_chat.messages[--s_chat.count]);
  }
}
