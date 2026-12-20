#include "volume.h"

#include "sound.h"

static const char* const LEVELS[] = {"250%", "200%", "150%", "100%", "50%"};

static MenuLayer* s_menu;
static GColor s_highlight;

static uint16_t prv_count(MenuLayer* menu, uint16_t section, void* context) {
  return ARRAY_LENGTH(LEVELS);
}

static void prv_draw(GContext* ctx, const Layer* cell, MenuIndex* index, void* context) {
  menu_cell_basic_draw(ctx, cell, LEVELS[index->row], NULL, NULL);
}

static void prv_select(MenuLayer* menu, MenuIndex* index, void* context) {
  sound_set_volume(atoi(LEVELS[index->row]));
  window_stack_pop(true);
}

static void prv_load(Window* window) {
  Layer* root = window_get_root_layer(window);
  const int last = ARRAY_LENGTH(LEVELS) - 1;
  int current = 0;
  while (current < last && atoi(LEVELS[current + 1]) >= sound_volume()) current++;

  s_menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu, NULL,
                           (MenuLayerCallbacks){
                               .get_num_rows = prv_count,
                               .draw_row = prv_draw,
                               .select_click = prv_select,
                           });
  menu_layer_set_highlight_colors(s_menu, s_highlight, GColorBlack);
  menu_layer_set_click_config_onto_window(s_menu, window);
  menu_layer_set_selected_index(s_menu, MenuIndex(0, current), MenuRowAlignCenter, false);
  layer_add_child(root, menu_layer_get_layer(s_menu));
}

static void prv_unload(Window* window) {
  menu_layer_destroy(s_menu);
  window_destroy(window);
}

Window* volume_create(GColor highlight) {
  s_highlight = highlight;
  Window* window = window_create();
  window_set_window_handlers(window, (WindowHandlers){.load = prv_load, .unload = prv_unload});
  return window;
}
