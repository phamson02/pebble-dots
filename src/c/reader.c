#include "reader.h"

#include "flow.h"
#include "metrics.h"
#include "scroll.h"
#include "util.h"

static Scroll s_scroll;
static Layer* s_text_layer;
static char* s_text;
static GFont s_font;

static void prv_draw(Layer* layer, GContext* ctx) {
  const Page page = page_moving(0, scroll_rest(&s_scroll), scroll_top(&s_scroll));
  graphics_context_set_text_color(ctx, GColorBlack);
  flow_text(ctx, page, s_text, s_font, PAGE_TOP, 0, GTextAlignmentLeft);
  flow_mask(ctx, scroll_top(&s_scroll));
}

static void prv_turn(int step) {
  const int16_t page = PBL_IF_ROUND_ELSE(PAGE_HEIGHT, scroll_view(&s_scroll).h - SCROLL_OVERLAP);
  scroll_to(&s_scroll, scroll_rest(&s_scroll) + step * page, true);
  layer_mark_dirty(s_text_layer);
}

static void prv_scroll_click(ClickRecognizerRef recognizer, void* context) {
  prv_turn(click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP ? -1 : 1);
}

static void prv_click_config(void* context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, SCROLL_REPEAT_MS, prv_scroll_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, SCROLL_REPEAT_MS, prv_scroll_click);
}

static void prv_load(Window* window) {
  Layer* root = window_get_root_layer(window);
  const GSize size = layer_get_bounds(root).size;

  int16_t height = flow_text(NULL, page_at(0), s_text, s_font, PAGE_TOP, 0, GTextAlignmentLeft) +
                   PBL_IF_ROUND_ELSE(0, 2 * GAP);
#ifdef PBL_ROUND
  height = (height - 1) / PAGE_HEIGHT * PAGE_HEIGHT + size.h;
#endif
  s_text_layer = layer_create(GRect(0, 0, size.w, height));
  layer_set_update_proc(s_text_layer, prv_draw);

  scroll_load(&s_scroll, window, root,
              (ScrollHandlers){
                  .click_config = prv_click_config,
                  .turned = prv_turn,
              });
  scroll_set_content(&s_scroll, s_text_layer);
  scroll_resize(&s_scroll, height);
}

static void prv_appear(Window* window) { scroll_appear(&s_scroll); }

static void prv_disappear(Window* window) { scroll_disappear(&s_scroll); }

static void prv_unload(Window* window) {
  layer_destroy(s_text_layer);
  scroll_unload(&s_scroll);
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
  window_set_window_handlers(window, (WindowHandlers){
                                         .load = prv_load,
                                         .appear = prv_appear,
                                         .disappear = prv_disappear,
                                         .unload = prv_unload,
                                     });
  return window;
}
