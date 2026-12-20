#include "chat.h"

#define BUBBLE_COLOR GColorSpringBud
#define RECEIPT_COLOR GColorDarkGray
#define TYPING_COLOR GColorLightGray
#define ERROR_COLOR GColorDarkCandyAppleRed

#define LOADING_HEIGHT 20
#define MARGIN 10
#define GAP 10
#define TEXT_LIFT 5
#define BUBBLE_PADDING 8
#define BUBBLE_INDENT 20
#define BUBBLE_RADIUS 8
#define RECEIPT_HEIGHT 18
#define TICK_WIDTH 10
#define TYPING_WIDTH 54
#define TYPING_HEIGHT 28
#define BUTTON_RADIUS 12
#define BUTTON_VISIBLE 8
#define SCROLL_OVERLAP 40
#define SCROLL_REPEAT_MS 250
#define TEXT_HEIGHT_MAX 20000

#define FRAME_MS 80
#define FRAMES 24

#define MAX_MESSAGES 40
#define HEIGHT_LIMIT 24000
#define ERROR_SIZE 96
#define SEND_LIMIT_MS (60 * 1000)
#define ANSWER_LIMIT_MS (6 * 60 * 1000)
#define HISTORY_LIMIT_MS (60 * 1000)

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))

typedef struct {
  bool mine;
  char* text;
  GRect box;
} Message;

static ClickHandler s_select;
static ScrollLayer* s_scroll_layer;
static Layer* s_content_layer;
static Layer* s_button_layer;
static GBitmap* s_picture;
static AppTimer* s_frame_timer;
static AppTimer* s_limit_timer;
static AppTimer* s_history_timer;

static Message s_messages[MAX_MESSAGES];
static int s_count;
static int16_t s_latest_y;
static int16_t s_end_y;
static int16_t s_height;
static bool s_loaded;
static bool s_loading;
static bool s_more;
static bool s_history_failed;
static bool s_needs_setup;
static bool s_history_full;
static State s_state;
static char s_error[ERROR_SIZE];
static int s_frame;

State chat_state(void) { return s_state; }

bool chat_waiting(void) {
  return s_state == StateSending || s_state == StateSent || s_state == StateTyping;
}

bool chat_needs_setup(void) { return s_needs_setup; }

static bool prv_receipt_shown(void) {
  return chat_waiting() && s_count && s_messages[s_count - 1].mine;
}

static GFont prv_font(bool reply) {
  static const char* const labels[] = {FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_18_BOLD,
                                       FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_24_BOLD};
  // One size below Emery's notification body text.
  static const char* const body[] = {
      [PreferredContentSizeSmall] = FONT_KEY_GOTHIC_14_BOLD,
      [PreferredContentSizeMedium] = FONT_KEY_GOTHIC_18_BOLD,
      [PreferredContentSizeLarge] = FONT_KEY_GOTHIC_24_BOLD,
      [PreferredContentSizeExtraLarge] = FONT_KEY_GOTHIC_28_BOLD,
  };
  return fonts_get_system_font((reply ? body : labels)[preferred_content_size()]);
}

static GSize prv_measure(const char* text, GFont font, int16_t width) {
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, width, TEXT_HEIGHT_MAX),
                                               GTextOverflowModeWordWrap, GTextAlignmentLeft);
}

static GSize prv_view_size(void) {
  return layer_get_frame(scroll_layer_get_layer(s_scroll_layer)).size;
}

static int16_t prv_top(void) { return -scroll_layer_get_content_offset(s_scroll_layer).y; }

static GRect prv_message_box(bool mine, const char* text) {
  const int16_t view_width = prv_view_size().w;
  const int16_t width = view_width - 2 * MARGIN;

  if (mine) {
    const GSize size =
        prv_measure(text, prv_font(false), width - BUBBLE_INDENT - 2 * BUBBLE_PADDING);
    const int16_t bubble_width = size.w + 2 * BUBBLE_PADDING;
    return GRect(view_width - MARGIN - bubble_width, 0, bubble_width, size.h + BUBBLE_PADDING);
  }
  return GRect(MARGIN, 0, width, prv_measure(text, prv_font(true), width).h);
}

static void prv_layout(void) {
  const GSize window = prv_view_size();
  int16_t y = GAP + (s_more ? LOADING_HEIGHT : 0);

  s_latest_y = 0;
  for (int i = 0; i < s_count; i++) {
    Message* message = &s_messages[i];
    message->box.origin.y = message->mine ? y : y - TEXT_LIFT;
    if (message->mine) {
      s_latest_y = y - GAP;
    }
    y += message->box.size.h + GAP;
  }

  if (prv_receipt_shown()) {
    y += RECEIPT_HEIGHT;
  }
  s_end_y = y;
  if (s_state == StateTyping) {
    y += TYPING_HEIGHT + GAP;
  } else if (s_state == StateFailed) {
    y += prv_measure(s_error, prv_font(false), window.w - 2 * MARGIN).h + GAP;
  }
  s_height = MAX(y, s_latest_y + window.h);
  layer_set_frame(s_content_layer, GRect(0, 0, window.w, s_height));
  scroll_layer_set_content_size(s_scroll_layer, GSize(window.w, s_height));
  layer_mark_dirty(s_content_layer);
}

static void prv_layout_in_place(int anchor) {
  const int16_t top = prv_top();
  const int16_t before = anchor < s_count ? s_messages[anchor].box.origin.y : 0;

  prv_layout();
  if (anchor < s_count) {
    const int16_t moved = s_messages[anchor].box.origin.y - before;
    scroll_layer_set_content_offset(s_scroll_layer, GPoint(0, -(top + moved)), false);
  }
}

static void prv_scroll_to(int16_t y, bool animated) {
  const int16_t bottom = s_height - prv_view_size().h;
  y = MAX(0, MIN(y, bottom));
  scroll_layer_set_content_offset(s_scroll_layer, GPoint(0, -y), animated);
}

static void prv_draw_text(GContext* ctx, const char* text, GFont font, GRect box, GColor color,
                          GTextAlignment alignment) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, alignment, NULL);
}

static void prv_draw_receipt(GContext* ctx, int16_t right, int16_t y) {
  static const char* const LABELS[] = {
      [StateSending] = "Sending…",
      [StateSent] = "Sent",
      [StateTyping] = "Read",
  };
  const int ticks = s_state - StateSending;

  graphics_context_set_stroke_color(ctx, RECEIPT_COLOR);
  graphics_context_set_stroke_width(ctx, 2);
  for (int i = 0; i < ticks; i++) {
    const GPoint corner = GPoint(right - 7 - i * 5, y + 13);
    graphics_draw_line(ctx, GPoint(corner.x - 3, corner.y - 3), corner);
    graphics_draw_line(ctx, corner, GPoint(corner.x + 6, corner.y - 7));
  }
  if (ticks) {
    right -= TICK_WIDTH + 5 * ticks;
  }
  prv_draw_text(ctx, LABELS[s_state], fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                GRect(0, y, right, RECEIPT_HEIGHT), RECEIPT_COLOR, GTextAlignmentRight);
}

static void prv_draw_typing(GContext* ctx, int16_t y) {
  const GRect box = GRect(MARGIN, y, TYPING_WIDTH, TYPING_HEIGHT);

  graphics_context_set_fill_color(ctx, TYPING_COLOR);
  graphics_fill_rect(ctx, box, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomLeft);
  graphics_context_set_fill_color(ctx, GColorBlack);
  for (int i = 0; i < 3; i++) {
    const int32_t angle = TRIG_MAX_ANGLE * (2 * s_frame - 4 * i) / FRAMES;
    const int16_t lift = MAX(0, sin_lookup(angle)) * 5 / TRIG_MAX_RATIO;
    graphics_fill_circle(ctx, GPoint(box.origin.x + 14 + 13 * i, y + TYPING_HEIGHT / 2 + 1 - lift),
                         3);
  }
}

static void prv_draw_empty(GContext* ctx, GSize view) {
  const GSize picture = gbitmap_get_bounds(s_picture).size;
  const GRect box =
      GRect((view.w - picture.w) / 2, view.h / 2 - picture.h + 12, picture.w, picture.h);

  graphics_context_set_compositing_mode(ctx, GCompOpSet);
  graphics_draw_bitmap_in_rect(ctx, s_picture, box);
  const char* hint =
      s_needs_setup ? "To connect, open Dots settings in the Pebble app" : "Press Select to talk";
  prv_draw_text(ctx, hint, prv_font(false),
                GRect(MARGIN, view.h / 2 + 24, view.w - 2 * MARGIN, view.h / 2 - 24), GColorBlack,
                GTextAlignmentCenter);
}

static void prv_draw_content(Layer* layer, GContext* ctx) {
  const GSize view = prv_view_size();
  const int16_t top = prv_top();

  if (s_more) {
    const char* hint = s_history_failed ? "Up to retry history" : "Up for older messages";
    prv_draw_text(ctx, s_loading ? "Loading…" : hint,
                  fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                  GRect(0, GAP / 2, view.w, LOADING_HEIGHT), RECEIPT_COLOR, GTextAlignmentCenter);
  }
  if (!s_count && s_state == StateIdle) {
    prv_draw_empty(ctx, view);
    return;
  }
  for (int i = 0; i < s_count; i++) {
    const Message* message = &s_messages[i];
    const GRect box = message->box;
    if (box.origin.y + box.size.h < top || box.origin.y > top + view.h) {
      continue;
    }
    if (message->mine) {
      graphics_context_set_fill_color(ctx, BUBBLE_COLOR);
      graphics_fill_rect(ctx, box, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomRight);
      prv_draw_text(ctx, message->text, prv_font(false),
                    GRect(box.origin.x + BUBBLE_PADDING, box.origin.y,
                          box.size.w - 2 * BUBBLE_PADDING, box.size.h),
                    GColorBlack, GTextAlignmentLeft);
    } else {
      prv_draw_text(ctx, message->text, prv_font(true), box, GColorBlack, GTextAlignmentLeft);
    }
  }

  if (prv_receipt_shown()) {
    prv_draw_receipt(ctx, view.w - MARGIN, s_end_y - RECEIPT_HEIGHT - GAP);
  }
  if (s_state == StateTyping) {
    prv_draw_typing(ctx, s_end_y);
  } else if (s_state == StateFailed) {
    prv_draw_text(ctx, s_error, prv_font(false),
                  GRect(MARGIN, s_end_y - TEXT_LIFT, view.w - 2 * MARGIN, view.h), ERROR_COLOR,
                  GTextAlignmentRight);
  }
}

static void prv_draw_button(Layer* layer, GContext* ctx) {
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_circle(ctx, GPoint(BUTTON_RADIUS, BUTTON_RADIUS), BUTTON_RADIUS);
}

static void prv_animate_typing(void* context) {
  s_frame = (s_frame + 1) % FRAMES;
  layer_mark_dirty(s_content_layer);
  s_frame_timer = app_timer_register(FRAME_MS, prv_animate_typing, NULL);
}

static void prv_update_button(void) {
  layer_set_hidden(s_button_layer, chat_waiting() || s_needs_setup);
}

static void prv_give_up(void* context) {
  s_limit_timer = NULL;
  chat_fail("No reply from your phone");
}

void chat_set_state(State state) {
  s_state = state;
  if (s_limit_timer) {
    app_timer_cancel(s_limit_timer);
    s_limit_timer = NULL;
  }
  if (chat_waiting()) {
    s_limit_timer = app_timer_register(state == StateSending ? SEND_LIMIT_MS : ANSWER_LIMIT_MS,
                                       prv_give_up, NULL);
  }
  prv_update_button();
  prv_layout();
  if (state == StateSending) prv_scroll_to(s_latest_y, true);
  if (state == StateTyping && !s_frame_timer) {
    prv_animate_typing(NULL);
  } else if (state != StateTyping && s_frame_timer) {
    app_timer_cancel(s_frame_timer);
    s_frame_timer = NULL;
  }
}

void chat_set_needs_setup(bool needs_setup) {
  s_needs_setup = needs_setup;
  prv_update_button();
  layer_mark_dirty(s_content_layer);
}

void chat_fail(const char* error) {
  snprintf(s_error, sizeof(s_error), "%s.\nPress Select to try again.", error);
  chat_set_state(StateFailed);
  prv_scroll_to(s_height - prv_view_size().h, true);
}

static void prv_remove_oldest(void) {
  free(s_messages[0].text);
  s_count--;
  s_more = false;
  s_history_full = true;
  memmove(s_messages, s_messages + 1, s_count * sizeof(Message));
}

static bool prv_add_message(bool mine, const char* text) {
  char* copy;
  Message message = {.mine = mine, .box = prv_message_box(mine, text)};

  while (s_count == MAX_MESSAGES ||
         (s_count && s_height + message.box.size.h + GAP > HEIGHT_LIMIT)) {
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
  s_messages[s_count++] = message;
  return true;
}

void chat_prepend(bool mine, const char* text) {
  if (s_history_full) {
    return;
  }
  Message message = {.mine = mine, .box = prv_message_box(mine, text)};
  if (s_count == MAX_MESSAGES || s_height + message.box.size.h + GAP > HEIGHT_LIMIT ||
      !(message.text = malloc(strlen(text) + 1))) {
    s_history_full = true;
    return;
  }
  strcpy(message.text, text);
  memmove(s_messages + 1, s_messages, s_count * sizeof(Message));
  s_messages[0] = message;
  s_count++;
  prv_layout_in_place(1);
}

bool chat_add_question(const char* text) { return prv_add_message(true, text); }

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
  prv_layout_in_place(0);
  if (!s_loaded) {
    s_loaded = true;
    prv_scroll_to(s_latest_y, false);
  }
}

static void prv_load_older(void) {
  DictionaryIterator* iter;

  if ((!s_more && s_loaded) || s_loading || s_history_full) {
    return;
  }
  if (app_message_outbox_begin(&iter) == APP_MSG_OK) {
    dict_write_uint8(iter, MESSAGE_KEY_OLDER, 1);
    s_loading = app_message_outbox_send() == APP_MSG_OK;
    if (s_loading) {
      s_history_timer = app_timer_register(HISTORY_LIMIT_MS, prv_history_timeout, NULL);
      layer_mark_dirty(s_content_layer);
    }
  }
}

static void prv_scrolled(ScrollLayer* scroll_layer, void* context) {
  if (s_loaded && !s_history_failed && prv_top() <= 0) {
    prv_load_older();
  }
}

bool chat_show_answer(const char* text) {
  const bool first = !s_count || s_messages[s_count - 1].mine;

  if (!first) {
    free(s_messages[--s_count].text);
  }
  if (!prv_add_message(false, text)) {
    chat_fail("Reply too large");
    return false;
  }
  chat_set_state(StateIdle);
  if (first && s_count) {
    prv_scroll_to(MAX(s_latest_y, s_messages[s_count - 1].box.origin.y - prv_view_size().h / 3),
                  true);
  }
  if (first && !quiet_time_is_active()) {
    vibes_short_pulse();
  }
  light_enable_interaction();
  return true;
}

static void prv_scroll_click(ClickRecognizerRef recognizer, void* context) {
  const int16_t page = prv_view_size().h - SCROLL_OVERLAP;
  const bool up = click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP;

  if (up && prv_top() <= 0) {
    prv_load_older();
  }
  prv_scroll_to(prv_top() + (up ? -page : page), true);
}

static void prv_click_config(void* context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, s_select);
  window_single_repeating_click_subscribe(BUTTON_ID_UP, SCROLL_REPEAT_MS, prv_scroll_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, SCROLL_REPEAT_MS, prv_scroll_click);
}

void chat_load(Window* window, ClickHandler select) {
  s_select = select;
  Layer* root = window_get_root_layer(window);
  const GSize size = layer_get_bounds(root).size;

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

  const GRect button = GRect(size.w - BUTTON_VISIBLE, size.h / 2 - BUTTON_RADIUS, BUTTON_VISIBLE,
                             2 * BUTTON_RADIUS + 1);
  s_button_layer = layer_create(button);
  layer_set_update_proc(s_button_layer, prv_draw_button);
  layer_add_child(root, s_button_layer);
  prv_layout();
}

void chat_unload(Window* window) {
  if (s_limit_timer) {
    app_timer_cancel(s_limit_timer);
  }
  if (s_frame_timer) {
    app_timer_cancel(s_frame_timer);
  }
  prv_end_loading();
  animation_unschedule_all();
  layer_destroy(s_button_layer);
  layer_destroy(s_content_layer);
  scroll_layer_destroy(s_scroll_layer);
  gbitmap_destroy(s_picture);
  while (s_count) {
    free(s_messages[--s_count].text);
  }
}
