#include "voice.h"

#include "chat.h"
#include "recorder.h"
#include "theme.h"

#define RECORD_LIMIT_S 120
#define COUNTDOWN_S 10
#define TEXT_HEIGHT 24
#define BAR_HEIGHT 38
#define BAR_TEXT_X 43
#define BAR_TEXT_LIFT 2
#define COUNT_RIGHT 10

static Layer* s_layer;
static AppTimer* s_limit;
static bool s_open;
static int s_seconds_left;
static void (*s_time_up)(void);

bool voice_open(void) { return s_open; }

static void prv_cancel_limit(void) {
  if (s_limit) app_timer_cancel(s_limit);
  s_limit = NULL;
}

static void prv_close(void) {
  prv_cancel_limit();
  s_open = false;
  layer_mark_dirty(s_layer);
}

void voice_close(void) {
  if (!s_open) return;
  recorder_cancel();
  prv_close();
}

static void prv_failed(const char* error) {
  voice_close();
  chat_fail(error);
}

static void prv_second(void* context) {
  s_limit = NULL;
  if (--s_seconds_left == 0) {
    s_time_up();
    return;
  }
  s_limit = app_timer_register(1000, prv_second, NULL);
  if (s_seconds_left <= COUNTDOWN_S) layer_mark_dirty(s_layer);
}

static void prv_allowed(void* context) { mic_stream_to_phone_stop(); }

static void prv_refused(MicStreamStopReason reason, void* context) {}

// Only a stream request makes the phone ask for the microphone permission.
static void prv_ask_permission(void) {
  mic_stream_to_phone_start((MicStreamHandlers){.started = prv_allowed, .stopped = prv_refused},
                            NULL);
}

void voice_start(void) {
  if (s_open) return;
  const MicCaptureStartResult result = recorder_start(prv_failed);
  if (result != MicCaptureStartOk) {
    const bool denied = result == MicCaptureStartErrPermissionDenied;
    if (denied) prv_ask_permission();
    chat_fail(denied ? "Allow the microphone in Pebble" : "Microphone unavailable");
    return;
  }
  s_open = true;
  s_seconds_left = RECORD_LIMIT_S;
  s_limit = app_timer_register(1000, prv_second, NULL);
  layer_mark_dirty(s_layer);
}

bool voice_send(void) {
  if (!s_open) return false;
  recorder_stop();
  prv_close();
  return true;
}

// Stands in until the watch's own Listening bar has slid over it.
static void prv_draw_listening(GContext* ctx, GSize size) {
  const GRect bar = GRect(0, size.h - BAR_HEIGHT, size.w, BAR_HEIGHT);
  graphics_context_set_fill_color(ctx, GColorLightGray);
  graphics_fill_rect(ctx, bar, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "Listening...", fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                     GRect(BAR_TEXT_X, bar.origin.y - BAR_TEXT_LIFT, size.w, BAR_HEIGHT),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

// The watch draws its own Listening bar, and leaves room beside it.
static void prv_draw(Layer* layer, GContext* ctx) {
  GRect area;
  if (s_open) prv_draw_listening(ctx, layer_get_bounds(layer).size);
  if (!layer_get_mic_accessory_bounds(layer, &area)) return;
  const bool ending = s_seconds_left <= COUNTDOWN_S;
  const GFont font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  GRect left = area;
  if (ending) left.size.w = area.size.w * s_seconds_left / COUNTDOWN_S;
  graphics_context_set_fill_color(ctx, GColorLightGray);
  graphics_fill_rect(ctx, area, 0, GCornerNone);
  graphics_context_set_fill_color(ctx, theme_color());
  graphics_fill_rect(ctx, left, 0, GCornerNone);
  area.origin.y += (area.size.h - TEXT_HEIGHT) / 2;
  area.size.h = TEXT_HEIGHT;
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "Select to send", font, area,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  if (ending) {
    char count[4];
    snprintf(count, sizeof(count), "%d", s_seconds_left);
    area.size.w -= COUNT_RIGHT;
    graphics_draw_text(ctx, count, font, area, GTextOverflowModeTrailingEllipsis,
                       GTextAlignmentRight, NULL);
  }
}

void voice_load(Window* window, void (*time_up)(void)) {
  s_time_up = time_up;
  Layer* root = window_get_root_layer(window);
  s_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(root, s_layer);
}

void voice_unload(void) { layer_destroy(s_layer); }
