#include "reader.h"
#include "metrics.h"

static ScrollLayer* s_scroll_layer;
static TextLayer* s_text_layer;
static char* s_text;
static GFont s_font;

static void prv_scroll_click(ClickRecognizerRef recognizer, void* context) {
  const GRect frame = layer_get_frame(scroll_layer_get_layer(s_scroll_layer));
  const int16_t page = frame.size.h - SCROLL_OVERLAP;
  const bool up = click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP;
  const int16_t y = scroll_layer_get_content_offset(s_scroll_layer).y;
  scroll_layer_set_content_offset(s_scroll_layer, GPoint(0, y + (up ? page : -page)), true);
}

static void prv_click_config(void* context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, SCROLL_REPEAT_MS, prv_scroll_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, SCROLL_REPEAT_MS, prv_scroll_click);
}

static void prv_load(Window* window) {
  Layer* root = window_get_root_layer(window);
  const GSize size = layer_get_bounds(root).size;

  s_text_layer = text_layer_create(GRect(MARGIN, 0, size.w - 2 * MARGIN, TEXT_HEIGHT_MAX));
  text_layer_set_font(s_text_layer, s_font);
  text_layer_set_text(s_text_layer, s_text);
  const int16_t height = text_layer_get_content_size(s_text_layer).h + 2 * GAP;
  text_layer_set_size(s_text_layer, GSize(size.w - 2 * MARGIN, height));

  s_scroll_layer = scroll_layer_create(GRect(0, 0, size.w, size.h));
  scroll_layer_set_shadow_hidden(s_scroll_layer, true);
  scroll_layer_set_callbacks(s_scroll_layer,
                             (ScrollLayerCallbacks){.click_config_provider = prv_click_config});
  scroll_layer_set_click_config_onto_window(s_scroll_layer, window);
  scroll_layer_set_content_size(s_scroll_layer, GSize(size.w, height));
  scroll_layer_add_child(s_scroll_layer, text_layer_get_layer(s_text_layer));
  layer_add_child(root, scroll_layer_get_layer(s_scroll_layer));
}

static void prv_unload(Window* window) {
  text_layer_destroy(s_text_layer);
  scroll_layer_destroy(s_scroll_layer);
  window_destroy(window);
  free(s_text);
  s_text = NULL;
}

Window* reader_create(const char* text, GFont font) {
  if (s_text || !(s_text = malloc(strlen(text) + 1))) {
    return NULL;
  }
  strcpy(s_text, text);
  s_font = font;
  Window* window = window_create();
  window_set_window_handlers(window, (WindowHandlers){.load = prv_load, .unload = prv_unload});
  return window;
}
