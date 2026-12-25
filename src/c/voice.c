#include "voice.h"

#include "chat.h"
#include "recorder.h"
#include "theme.h"
#include "util.h"
#include "watch.h"

#define RECORD_LIMIT_S 120
#define COUNTDOWN_S 10
#define TEXT_HEIGHT 24
#define COUNT_HEIGHT 32
// Only on a black and white watch, whose own bar has the same border.
#define BAR_BORDER 2
#define COUNT_LINE 4

// On a round screen, the band wraps the watch's Listening dome.
#define BAND_WIDTH 32
#define BAND_TOP (PBL_DISPLAY_HEIGHT - DOME_HEIGHT - BAND_WIDTH)
#define BAND_RADIUS (DOME_RADIUS + BAND_WIDTH)
#define BAND_CENTER_Y (BAND_TOP + BAND_RADIUS)
#define BAND_TEXT_Y (BAND_TOP + 15)
#define BAND_IMAGE_Y (BAND_TOP + 4)
#define BAND_ANGLE 48

static Layer* s_layer;
static GBitmap* s_shade;
#ifdef PBL_ROUND
static GBitmap* s_select;
#endif
static AppTimer* s_limit;
static bool s_open;
static int s_seconds_left;
static void (*s_time_up)(void);

bool voice_open(void) { return s_open; }

GRect voice_port(GSize view) {
  const int16_t top = s_open ? HINT_BOTTOM : 0;
  // The watch shortens a rectangular view itself.
  const int16_t bottom = PBL_IF_ROUND_ELSE(s_open ? BAND_TOP : view.h, view.h);
  return GRect(0, top, view.w, bottom - top);
}

static void prv_close(void) {
  cancel_timer(&s_limit);
  s_open = false;
  layer_mark_dirty(s_layer);
  chat_refresh();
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

static bool prv_ending(void) { return s_seconds_left <= COUNTDOWN_S; }

static void prv_draw_text(GContext* ctx, const char* text, const char* font, GRect box,
                          int16_t height, GColor color) {
  box.origin.y += (box.size.h - height) / 2;
  box.size.h = height;
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, fonts_get_system_font(font), box,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_draw_count(GContext* ctx, GRect box) {
  char count[12];
  snprintf(count, sizeof(count), "%d", s_seconds_left);
  prv_draw_text(ctx, count, FONT_KEY_GOTHIC_24_BOLD, box, COUNT_HEIGHT, GColorBlack);
}

// Drawn behind the chat.
static void prv_draw_back(Layer* root, GContext* ctx) {
  const int16_t width = layer_get_bounds(root).size.w;
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, layer_get_bounds(root), 0, GCornerNone);
  if (!s_open) return;
  graphics_draw_bitmap_in_rect(ctx, s_shade,
                               GRect(0, 0, width, gbitmap_get_bounds(s_shade).size.h));
  prv_draw_text(ctx, "Back to cancel", FONT_KEY_GOTHIC_18_BOLD,
                GRect(0, HINT_Y, width, TEXT_HEIGHT), TEXT_HEIGHT, GColorBlack);
}

#ifdef PBL_ROUND
static void prv_draw_band(GContext* ctx, int16_t slide, int to, GColor color) {
  const GRect circle = GRect(PBL_DISPLAY_WIDTH / 2 - BAND_RADIUS,
                             BAND_CENTER_Y - BAND_RADIUS + slide, 2 * BAND_RADIUS, 2 * BAND_RADIUS);
  graphics_context_set_fill_color(ctx, color);
  graphics_fill_radial(ctx, circle, GOvalScaleModeFitCircle, BAND_RADIUS,
                       DEG_TO_TRIGANGLE(-BAND_ANGLE), DEG_TO_TRIGANGLE(to));
}

// The band slides in and out with the dome.
static void prv_draw(Layer* layer, GContext* ctx) {
  const int16_t height = layer_get_unobstructed_bounds(layer).size.h;
  const int16_t slide = height - (PBL_DISPLAY_HEIGHT - DOME_HEIGHT);
  if (!s_open && height == PBL_DISPLAY_HEIGHT) return;
  prv_draw_band(ctx, slide, BAND_ANGLE, prv_ending() ? GColorLightGray : theme_color());
  if (prv_ending()) {
    prv_draw_band(ctx, slide, -BAND_ANGLE + 2 * BAND_ANGLE * s_seconds_left / COUNTDOWN_S,
                  theme_color());
    prv_draw_count(ctx, GRect(0, BAND_TEXT_Y - COUNT_HEIGHT / 2 + slide, PBL_DISPLAY_WIDTH,
                              COUNT_HEIGHT));
    return;
  }
  // The watch can't draw text along a curve.
  const GSize size = gbitmap_get_bounds(s_select).size;
  graphics_context_set_compositing_mode(ctx, GCompOpSet);
  graphics_draw_bitmap_in_rect(ctx, s_select,
                               GRect((PBL_DISPLAY_WIDTH - size.w) / 2, BAND_IMAGE_Y + slide,
                                     size.w, size.h));
}
#else
static void prv_draw_bar(GContext* ctx, GRect bar) {
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorLightGray, GColorBlack));
  graphics_fill_rect(ctx, bar, 0, GCornerNone);
#ifdef PBL_BW
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, grect_inset(bar, GEdgeInsets(BAR_BORDER, 0, 0, 0)), 0, GCornerNone);
#endif
}

// Stands in until the watch's own Listening bar has slid over it.
static void prv_draw_listening(GContext* ctx, GSize size) {
  const GRect bar = GRect(0, size.h - LISTENING_HEIGHT, size.w, LISTENING_HEIGHT);
  prv_draw_bar(ctx, bar);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "Listening...", fonts_get_system_font(LISTENING_FONT),
                     GRect(LISTENING_TEXT_X, bar.origin.y - LISTENING_TEXT_LIFT, size.w,
                           LISTENING_HEIGHT),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

// The watch draws its own Listening bar, and leaves room beside it.
static void prv_draw(Layer* layer, GContext* ctx) {
  GRect area;
  if (s_open) prv_draw_listening(ctx, layer_get_bounds(layer).size);
  if (!layer_get_mic_accessory_bounds(layer, &area)) return;
  GRect left = area;
  if (prv_ending()) {
    left.size.w = area.size.w * s_seconds_left / COUNTDOWN_S;
#ifdef PBL_BW
    // The number has to stay readable, so only a line gets shorter.
    left.origin.y += area.size.h - COUNT_LINE;
    left.size.h = COUNT_LINE;
#endif
  }
  prv_draw_bar(ctx, area);
  graphics_context_set_fill_color(ctx, theme_color());
  graphics_fill_rect(ctx, left, 0, GCornerNone);
  if (prv_ending()) {
    prv_draw_count(ctx, area);
  } else {
    prv_draw_text(ctx, "Select to send", FONT_KEY_GOTHIC_18_BOLD, area, TEXT_HEIGHT, theme_ink());
  }
}
#endif

void voice_load(Window* window, void (*time_up)(void)) {
  s_time_up = time_up;
  Layer* root = window_get_root_layer(window);
  s_shade = gbitmap_create_with_resource(RESOURCE_ID_SHADE);
#ifdef PBL_ROUND
  s_select = gbitmap_create_with_resource(RESOURCE_ID_SELECT_TO_SEND);
#endif
  layer_set_update_proc(root, prv_draw_back);
  s_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(root, s_layer);
}

void voice_unload(void) {
  layer_destroy(s_layer);
  gbitmap_destroy(s_shade);
#ifdef PBL_ROUND
  gbitmap_destroy(s_select);
#endif
}
