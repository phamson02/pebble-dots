#include "notice.h"

#include <pebble.h>

#include "metrics.h"
#include "render.h"
#include "theme.h"
#include "util.h"
#include "voice.h"

// A window that opens while a menu closes leaves the menu on the screen.
#define MENU_MS 500
#define NOTICE_MS 5000

static Window* s_window;
static AppTimer* s_timer;
static const char* s_text;

static void prv_draw(Layer* layer, GContext* ctx) {
  const GRect bounds = layer_get_bounds(layer);
  const GFont font = render_font(true);
  GRect box = grect_inset(bounds, GEdgeInsets(MARGIN));
  const GSize size = graphics_text_layout_get_content_size(
      s_text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter);
  box.origin.y = (bounds.size.h - size.h) / 2 - TEXT_LIFT;
  graphics_context_set_fill_color(ctx, theme_color());
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  graphics_context_set_text_color(ctx, theme_ink());
  graphics_draw_text(ctx, s_text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

static void prv_close(void* context) {
  s_timer = NULL;
  window_stack_remove(s_window, true);
}

static void prv_load(Window* window) {
  layer_set_update_proc(window_get_root_layer(window), prv_draw);
}

static void prv_unload(Window* window) {
  cancel_timer(&s_timer);
  window_destroy(window);
  s_window = NULL;
}

static void prv_open(void* context) {
  s_timer = NULL;
  if (voice_open()) return;
  if (!s_window) {
    s_window = window_create();
    window_set_window_handlers(s_window, (WindowHandlers){.load = prv_load, .unload = prv_unload});
    window_stack_push(s_window, true);
  }
  layer_mark_dirty(window_get_root_layer(s_window));
  s_timer = app_timer_register(NOTICE_MS, prv_close, NULL);
}

void notice_show(const char* text) {
  s_text = text;
  cancel_timer(&s_timer);
  s_timer = app_timer_register(MENU_MS, prv_open, NULL);
  // PebbleOS ignores a vibration while another one goes on.
  vibes_cancel();
  vibes_long_pulse();
  light_enable_interaction();
}
