#include "chat.h"

#include "actions.h"
#include "card.h"
#include "eyes.h"
#include "metrics.h"
#include "render.h"
#include "voice.h"

#define TAP_DISTANCE 10
#define MIN_VISIBLE 12
#define FRAME_MS 80

#define MAX_MESSAGES 80
#define HEIGHT_LIMIT 24000
#define ERROR_SIZE 96
#define TRANSCRIBE_LIMIT_MS (90 * 1000)
#define SEND_LIMIT_MS (60 * 1000)
#define ANSWER_LIMIT_MS (6 * 60 * 1000)
#define HISTORY_LIMIT_MS (60 * 1000)
#define SAME_REPLY_S 15

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))

static ChatLayout s_layout;
static ChatHandlers s_handlers;
static ScrollLayer* s_scroll_layer;
static Layer* s_content_layer;
static Layer* s_button_layer;
static GBitmap* s_picture;
static AppTimer* s_frame_timer;
static AppTimer* s_limit_timer;
static AppTimer* s_history_timer;

static Message s_messages[MAX_MESSAGES];
static int s_count;
static int s_picked = -1;
static int s_choice = -1;
static time_t s_last_reply;
static GPoint s_touched;
static int16_t s_scroll_target;
static bool s_appeared;
static bool s_loaded;
static bool s_collapsed;
static bool s_loading;
static bool s_more;
static bool s_history_failed;
static bool s_needs_setup;
static bool s_history_full;
static State s_state;
static char s_error[ERROR_SIZE];
static char s_emoji[8];
static int s_frame;

State chat_state(void) { return s_state; }

bool chat_sending(void) { return s_state == StateSending || s_state == StateTranscribing; }

bool chat_waiting(void) {
  return chat_sending() || s_state == StateSent || s_state == StateTyping ||
         s_state == StatePolling;
}

// The Dot is typing, or your own message is being written down.
static bool prv_dots_shown(void) {
  return s_state == StateTyping || s_state == StateFollowup || s_state == StateTranscribing;
}

bool chat_needs_setup(void) { return s_needs_setup; }

static bool prv_receipt_shown(void) {
  return chat_waiting() && s_state != StateTranscribing && s_count && s_messages[s_count - 1].mine;
}

static GSize prv_view_size(void) {
  return layer_get_frame(scroll_layer_get_layer(s_scroll_layer)).size;
}

static int16_t prv_top(void) { return -scroll_layer_get_content_offset(s_scroll_layer).y; }

static Message prv_message(bool mine, const char* text, int32_t number) {
  return render_measure(mine, text, number, prv_view_size().w);
}

// Select acts on the Dot's messages. Item s_count is "New message", shown only while picked.
static bool prv_selectable(int i) { return i == s_count ? s_layout.new_shown : !s_messages[i].mine; }

static GRect prv_item_box(int i) { return i == s_count ? s_layout.new_box : s_messages[i].box; }

static bool prv_visible_at(GRect box, int16_t top) {
  return box.origin.y + box.size.h >= top + MIN_VISIBLE &&
         box.origin.y + MIN_VISIBLE <= top + prv_view_size().h;
}

static bool prv_box_visible(GRect box) { return prv_visible_at(box, prv_top()); }

static bool prv_visible(int i) { return prv_box_visible(prv_item_box(i)); }

// The item picked last, or else the nearest message on screen.
static int prv_selected(void) {
  if (s_picked >= 0 && prv_selectable(s_picked) && prv_visible(s_picked)) return s_picked;
  const bool above = s_picked >= 0 && prv_item_box(s_picked).origin.y < prv_top();
  int selected = -1;
  for (int i = 0; i < s_count; i++) {
    if (s_messages[i].mine || !prv_visible(i)) continue;
    selected = i;
    if (above) break;
  }
  return selected;
}

static void prv_update_button(void) {
  layer_set_hidden(s_button_layer,
                   voice_open() || (s_state != StateFailed && prv_selected() < 0));
}

static bool prv_can_talk(void) {
  return s_loaded && !s_needs_setup && !voice_open() && !chat_sending() && s_state != StateFailed;
}

static int prv_choice_count(int i) {
  return i >= 0 && i < s_count && s_messages[i].card && prv_can_talk()
             ? card_choice_count(s_messages[i].text)
             : 0;
}

static GRect prv_choice_box(int i, int choice) {
  return card_choice_box(s_messages[i].text, render_font(true), s_messages[i].box, choice);
}

// The suggested reply picked in the selected message. One scrolled off screen can't be sent,
// but one still scrolling into view can.
static int prv_choice(void) {
  if (s_choice < 0 || prv_selected() != s_picked || s_choice >= prv_choice_count(s_picked)) return -1;
  const GRect box = prv_choice_box(s_picked, s_choice);
  const bool arriving = s_scroll_target && prv_visible_at(box, s_scroll_target);
  return arriving || prv_box_visible(box) ? s_choice : -1;
}

static EyesMood prv_mood(void) {
  const bool answered = s_loaded && !s_needs_setup && s_state == StateIdle && s_count &&
                        !s_messages[s_count - 1].mine;
  return answered ? EyesCalm : EyesHidden;
}

static bool prv_animating(void) {
  const int16_t end = s_layout.end_y - prv_top();
  return s_appeared && (prv_dots_shown() || s_state == StatePolling) && end > -TYPING_HEIGHT &&
         end < prv_view_size().h + RECEIPT_HEIGHT;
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

static ChatView prv_view(void) {
  return (ChatView){
      .size = prv_view_size(),
      .state = s_state,
      .error = s_error,
      .emoji = s_emoji,
      .picture = s_picture,
      .frame = s_frame,
      .top = prv_top(),
      .more = s_more,
      .loading = s_loading,
      .history_failed = s_history_failed,
      .needs_setup = s_needs_setup,
      .loaded = s_loaded,
      .collapsed = s_collapsed,
      .receipt = prv_receipt_shown(),
      .dots = prv_dots_shown(),
      .eyes = prv_mood() != EyesHidden,
      .new_message = prv_can_talk() && s_picked == s_count,
  };
}

static void prv_draw_content(Layer* layer, GContext* ctx) {
  ChatView view = prv_view();
  view.selected = voice_open() ? -1 : prv_selected();
  view.choice = prv_choice();
  render_chat(ctx, &s_layout, s_messages, s_count, &view);
}

static void prv_layout(void) {
  const ChatView view = prv_view();
  const GSize window = view.size;
  render_layout(&s_layout, s_messages, s_count, &view);
  layer_set_frame(s_content_layer, GRect(0, 0, window.w, s_layout.height));
  scroll_layer_set_content_size(s_scroll_layer, GSize(window.w, s_layout.height));
  layer_mark_dirty(s_content_layer);
  eyes_set(prv_mood(), s_layout.eyes_y);
  prv_update_button();
  prv_start_animation();
}

static void prv_layout_in_place(int anchor) {
  const int16_t top = prv_top();
  const int16_t before = anchor < s_count ? s_messages[anchor].box.origin.y : 0;

  prv_layout();
  if (anchor < s_count && s_messages[anchor].box.origin.y != before) {
    const int16_t moved = s_messages[anchor].box.origin.y - before;
    s_scroll_target = top + moved;
    scroll_layer_set_content_offset(s_scroll_layer, GPoint(0, -s_scroll_target), false);
  }
}

static int prv_first_visible(void) {
  int i = 0;
  while (i < s_count && s_messages[i].box.origin.y + s_messages[i].box.size.h <= prv_top()) i++;
  return i;
}

static int prv_find(int32_t number) {
  for (int i = s_count - 1; i >= 0 && number; i--) {
    if (s_messages[i].number == number) return i;
  }
  return -1;
}

static bool prv_replace_message(int i, const char* text) {
  Message message = prv_message(s_messages[i].mine, text, s_messages[i].number);
  if (!(message.text = malloc(strlen(text) + 1))) return false;
  strcpy(message.text, text);
  message.box = s_messages[i].box;
  message.time = s_messages[i].time;
  free(s_messages[i].text);
  s_messages[i] = message;
  if (i == s_picked) s_choice = -1;
  return true;
}

static const char* prv_message_text(int32_t number) {
  const int index = prv_find(number);
  return index < 0 ? NULL : s_messages[index].text;
}

static void prv_send_choice(int i, int choice) {
  const int32_t number = s_messages[i].number;
  char* text = card_choice_text(s_messages[i].text, choice);
  if (!text) return;
  card_remove_choices(s_messages[i].text);
  prv_replace_message(i, s_messages[i].text);
  s_handlers.reply(text, number);
  free(text);
}

void chat_open_selected(void) {
  const int selected = prv_selected();
  if (selected < 0) return;
  if (selected == s_count) {
    s_handlers.listen(NULL, NULL);
    return;
  }
  const int choice = prv_choice();
  if (choice >= 0) {
    prv_send_choice(selected, choice);
    return;
  }
  actions_open(&s_messages[selected], (MessageActions){
      .text = prv_message_text,
      .read_aloud = s_handlers.read_aloud,
  });
}

static void prv_touch(const TouchEvent* event, void* context) {
  if (event->type == TouchEvent_Touchdown) {
    s_touched = GPoint(event->x, event->y);
    s_scroll_target = 0;
  }
  if (event->type != TouchEvent_Liftoff || abs(event->x - s_touched.x) > TAP_DISTANCE ||
      abs(event->y - s_touched.y) > TAP_DISTANCE) {
    return;
  }
  if (voice_open()) {
    if (event->y >= prv_view_size().h) s_handlers.select(NULL, NULL);
    return;
  }
  const GPoint point = GPoint(prv_view_size().w / 2, event->y + prv_top());
  for (int i = 0; i <= s_count; i++) {
    const GRect box = prv_item_box(i);
    if (prv_selectable(i) && grect_contains_point(&box, &point)) {
      s_picked = i;
      s_choice = -1;
      for (int choice = prv_choice_count(i) - 1; choice >= 0; choice--) {
        const GRect choice_box = prv_choice_box(i, choice);
        if (grect_contains_point(&choice_box, &point)) {
          prv_send_choice(i, choice);
          return;
        }
      }
      layer_mark_dirty(s_content_layer);
      chat_open_selected();
      return;
    }
  }
}

void chat_appear(Window* window) {
  s_appeared = true;
  touch_service_subscribe(prv_touch, NULL);
  prv_start_animation();
}

void chat_disappear(Window* window) {
  s_appeared = false;
  touch_service_unsubscribe();
}

static void prv_scroll_to(int16_t y, bool animated) {
  const int16_t bottom = s_layout.height - prv_view_size().h;
  y = MAX(0, MIN(y, bottom));
  s_scroll_target = y;
  scroll_layer_set_content_offset(s_scroll_layer, GPoint(0, -y), animated);
}

void chat_collapse(void) {
  s_collapsed = true;
  prv_layout();
  prv_scroll_to(s_layout.bottom_y - prv_view_size().h, true);
}

static void prv_scroll_to_newest(void) {
  const int16_t view = prv_view_size().h;
  const int16_t newest = s_messages[s_count - 1].box.origin.y;
  prv_scroll_to(MAX(s_layout.latest_y, MIN(newest - view / 3, s_layout.end_y - view)), true);
}

static void prv_give_up(void* context) {
  s_limit_timer = NULL;
  chat_fail("No reply from your phone");
}

void chat_set_state(State state) {
  const bool at_end = MAX(prv_top(), s_scroll_target) + prv_view_size().h >= s_layout.end_y;
  s_state = state;
  if (s_limit_timer) {
    app_timer_cancel(s_limit_timer);
    s_limit_timer = NULL;
  }
  if (chat_waiting()) {
    const uint32_t limit = state == StateTranscribing ? TRANSCRIBE_LIMIT_MS
                           : state == StateSending    ? SEND_LIMIT_MS
                                                      : ANSWER_LIMIT_MS;
    s_limit_timer = app_timer_register(limit, prv_give_up, NULL);
  }
  prv_layout_in_place(prv_first_visible());
  if (state == StateSending && s_count) prv_scroll_to_newest();
  if (prv_dots_shown() && (at_end || state == StateTranscribing) &&
      s_layout.bottom_y > prv_top() + prv_view_size().h) {
    prv_scroll_to(s_layout.bottom_y - prv_view_size().h, true);
  }
}

void chat_set_emoji(const char* emoji) {
  snprintf(s_emoji, sizeof(s_emoji), "%s", emoji);
  layer_mark_dirty(s_content_layer);
}

void chat_set_needs_setup(bool needs_setup) {
  s_needs_setup = needs_setup;
  prv_layout();
}

void chat_fail(const char* error) {
  snprintf(s_error, sizeof(s_error), "%s.\nPress Select to try again.", error);
  chat_set_state(StateFailed);
  prv_scroll_to(s_layout.height - prv_view_size().h, true);
}

static void prv_remove(int index) {
  free(s_messages[index].text);
  s_count--;
  if (s_picked == index) s_picked = -1;
  if (s_picked > index) s_picked--;
  memmove(s_messages + index, s_messages + index + 1, (s_count - index) * sizeof(Message));
}

void chat_remove(int32_t number) {
  const int index = prv_find(number);
  if (index < 0) return;
  const int anchor = prv_first_visible();
  prv_remove(index);
  prv_layout_in_place(anchor - (index < anchor));
}

static void prv_remove_oldest(void) {
  prv_remove(0);
  s_more = false;
  s_history_full = true;
}

static bool prv_add_message(bool mine, const char* text, int32_t number, time_t time) {
  char* copy;
  Message message = prv_message(mine, text, number);

  while (s_count == MAX_MESSAGES ||
         (s_count && s_layout.full_height + message.full_height + GAP > HEIGHT_LIMIT)) {
    prv_remove_oldest();
    prv_layout();
  }
  while (!(copy = malloc(strlen(text) + 1)) && s_count) {
    prv_remove_oldest();
  }
  if (!copy) {
    return false;
  }
  message.text = strcpy(copy, text);
  message.time = time;
  s_messages[s_count++] = message;
  return true;
}

void chat_clear(void) {
  while (s_count) {
    free(s_messages[--s_count].text);
  }
  s_picked = -1;
  s_loaded = s_more = s_history_full = false;
  prv_layout();
}

void chat_show_history(bool mine, const char* text, int32_t number, time_t time, int32_t after) {
  const int old = prv_find(number);
  const int anchor = prv_first_visible();
  if (old >= 0) {
    if (prv_replace_message(old, text)) prv_layout_in_place(anchor);
    return;
  }
  if (s_history_full) return;
  const int index = prv_find(after) + 1;
  const bool follow = s_loaded && index == s_count && prv_top() + prv_view_size().h >= s_layout.end_y;
  Message message = prv_message(mine, text, number);
  if (s_count == MAX_MESSAGES || s_layout.full_height + message.full_height + GAP > HEIGHT_LIMIT ||
      !(message.text = malloc(strlen(text) + 1))) {
    s_history_full = true;
    return;
  }
  strcpy(message.text, text);
  message.time = time;
  memmove(s_messages + index + 1, s_messages + index, (s_count - index) * sizeof(Message));
  s_messages[index] = message;
  s_count++;
  if (s_picked >= index) s_picked++;
  prv_layout_in_place(anchor + (index <= anchor));
  if (follow) prv_scroll_to_newest();
}

bool chat_add_question(const char* text, int32_t turn) {
  return prv_add_message(true, text, -turn, time(NULL));
}

static void prv_history_timeout(void* context) {
  s_history_timer = NULL;
  s_loading = false;
  s_history_failed = true;
  layer_mark_dirty(s_content_layer);
}

static void prv_end_loading(void) {
  if (s_history_timer) {
    app_timer_cancel(s_history_timer);
    s_history_timer = NULL;
  }
  s_loading = false;
  layer_mark_dirty(s_content_layer);
}

void chat_finish_history(HistoryStatus status) {
  prv_end_loading();
  s_history_failed = status == HistoryFailed;
  s_more = (status == HistoryMore || s_history_failed) && !s_history_full && s_count < MAX_MESSAGES;
  const bool opening = !s_loaded;
  s_loaded = true;
  prv_layout_in_place(0);
  if (opening) prv_scroll_to(s_layout.latest_y, false);
}

static void prv_load_older(void) {
  if ((!s_more && s_loaded) || s_loading || s_history_full) return;
  s_loading = s_handlers.older();
  if (s_loading) {
    s_history_timer = app_timer_register(HISTORY_LIMIT_MS, prv_history_timeout, NULL);
    layer_mark_dirty(s_content_layer);
  }
}

static void prv_scrolled(ScrollLayer* scroll_layer, void* context) {
  prv_update_button();
  prv_start_animation();
  if (s_loaded && !s_history_failed && prv_top() <= 0) {
    prv_load_older();
  }
}

// Only a message sent after your last question counts as current, and ends the wait.
bool chat_show_latest(bool mine, const char* text, int32_t number, time_t sent, bool current,
                      bool quiet) {
  const int old = prv_find(number);
  const bool first = old < 0;
  const bool answer = first && !mine && current && chat_waiting();
  // Replies can come in several parts, which shouldn't interrupt reading the first.
  const bool more = !mine && !answer && time(NULL) - s_last_reply < SAME_REPLY_S;
  const bool at_end = prv_top() + prv_view_size().h >= s_layout.end_y;
  const bool scroll = first && (answer || (prv_top() >= s_layout.latest_y && (!more || at_end)));

  if (!(first ? prv_add_message(mine, text, number, sent) : prv_replace_message(old, text))) {
    chat_fail("Message too large");
    return false;
  }
  if (!mine) s_last_reply = time(NULL);
  if (first && !mine) s_collapsed = voice_open();
  if (!mine && current && (first || s_state == StateFollowup)) {
    chat_set_state(StateIdle);
  } else {
    prv_layout_in_place(prv_first_visible());
  }
  if (scroll) {
    if (!mine) {
      s_picked = s_count - 1;
      s_choice = -1;
    }
    prv_scroll_to_newest();
  }
  if (!mine && !quiet) {
    if (first && !more && !quiet_time_is_active()) vibes_short_pulse();
    light_enable_interaction();
  }
  return true;
}

static int prv_next_item(int step) {
  const int selected = prv_selected();
  if (selected < 0) return -1;
  for (int i = selected + step; i >= 0 && i < s_count; i += step) {
    if (!s_messages[i].mine) return i;
  }
  return -1;
}

// Down enters a message's suggested replies, and Up leaves them again.
static int prv_next_choice(int step) {
  const int selected = prv_selected();
  const int count = prv_choice_count(selected);
  const int current = prv_choice();
  if (current >= 0) return current + step < count ? current + step : -1;
  for (int i = 0; step > 0 && i < count; i++) {
    if (prv_box_visible(prv_choice_box(selected, i))) return i;
  }
  return -1;
}

static void prv_pick(int i) {
  s_picked = i;
  s_choice = -1;
  if (i == s_count) s_collapsed = true;
  prv_layout();
}

static void prv_reveal(GRect box, bool up) {
  const int16_t top = prv_top();
  const int16_t start = box.origin.y - GAP;
  const int16_t end = box.origin.y + box.size.h + GAP - prv_view_size().h;
  prv_scroll_to(up ? MIN(top, MAX(start, end)) : MAX(top, MIN(start, end)), true);
}

static void prv_scroll_click(ClickRecognizerRef recognizer, void* context) {
  const int16_t view = prv_view_size().h;
  const int16_t page = view - SCROLL_OVERLAP;
  const int16_t top = prv_top();
  const bool up = click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP;
  const int choice = prv_next_choice(up ? -1 : 1);
  const bool leaving = up && prv_choice() == 0;
  const int next = leaving ? s_picked : prv_next_item(up ? -1 : 1);

  if (choice >= 0) {
    prv_pick(prv_selected());
    s_choice = choice;
    prv_reveal(prv_choice_box(s_picked, choice), up);
    return;
  }

  if (next >= 0 && prv_visible(next)) {
    GRect box = prv_item_box(next);
    box.origin.y += TEXT_LIFT;
    prv_pick(next);
    prv_reveal(box, up);
    return;
  }
  if (!up && top + view >= s_layout.height && prv_can_talk()) {
    prv_pick(s_count);
    prv_scroll_to(s_layout.height, true);
    return;
  }
  if (up && s_layout.new_shown) {
    prv_pick(next);
  }
  if (up && top <= 0) {
    prv_load_older();
  }
  prv_scroll_to(top + (up ? -page : page), true);
}

static void prv_down_hold(ClickRecognizerRef recognizer, void* context) {
  if (prv_can_talk()) prv_pick(s_count);
  prv_scroll_to(s_layout.height, true);
}

static void prv_click_config(void* context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, s_handlers.select);
  window_long_click_subscribe(BUTTON_ID_SELECT, 0, s_handlers.listen, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, s_handlers.back);
  window_single_repeating_click_subscribe(BUTTON_ID_UP, SCROLL_REPEAT_MS, prv_scroll_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_scroll_click);
  window_long_click_subscribe(BUTTON_ID_DOWN, 0, prv_down_hold, NULL);
}

// The watch's Listening bar covers the bottom of the screen, so the chat gets shorter.
static void prv_area_changing(GRect area, void* context) {
  const int16_t top = s_scroll_target ? s_scroll_target : prv_top();
  const bool at_end = top + prv_view_size().h >= s_layout.end_y;
  scroll_layer_set_frame(s_scroll_layer, area);
  prv_layout();
  prv_scroll_to(at_end ? MAX(top, s_layout.bottom_y - area.size.h) : top, false);
}

void chat_load(Window* window, ChatHandlers handlers) {
  s_handlers = handlers;
  Layer* root = window_get_root_layer(window);
  const GSize size = layer_get_bounds(root).size;
  render_init(&s_layout, size.w);

  s_picture = gbitmap_create_with_resource(RESOURCE_ID_DOTS);
  s_scroll_layer = scroll_layer_create(GRect(0, 0, size.w, size.h));
  scroll_layer_set_shadow_hidden(s_scroll_layer, true);
  scroll_layer_set_callbacks(s_scroll_layer, (ScrollLayerCallbacks){
                                                 .click_config_provider = prv_click_config,
                                                 .content_offset_changed_handler = prv_scrolled,
                                             });
  scroll_layer_set_click_config_onto_window(s_scroll_layer, window);
  layer_add_child(root, scroll_layer_get_layer(s_scroll_layer));

  s_content_layer = layer_create(GRectZero);
  layer_set_update_proc(s_content_layer, prv_draw_content);
  scroll_layer_add_child(s_scroll_layer, s_content_layer);
  eyes_load(s_content_layer);

  const GRect button = GRect(size.w - BUTTON_VISIBLE, size.h / 2 - BUTTON_RADIUS, BUTTON_VISIBLE,
                             2 * BUTTON_RADIUS + 1);
  s_button_layer = layer_create(button);
  layer_set_update_proc(s_button_layer, render_button);
  layer_add_child(root, s_button_layer);
  prv_layout();
  unobstructed_area_service_subscribe(
      (UnobstructedAreaHandlers){.will_change = prv_area_changing}, NULL);
}

void chat_unload(Window* window) {
  unobstructed_area_service_unsubscribe();
  if (s_limit_timer) {
    app_timer_cancel(s_limit_timer);
  }
  if (s_frame_timer) {
    app_timer_cancel(s_frame_timer);
  }
  prv_end_loading();
  animation_unschedule_all();
  eyes_unload();
  layer_destroy(s_button_layer);
  layer_destroy(s_content_layer);
  scroll_layer_destroy(s_scroll_layer);
  gbitmap_destroy(s_picture);
  while (s_count) {
    free(s_messages[--s_count].text);
  }
}
