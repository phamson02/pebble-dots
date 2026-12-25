#include "theme.h"

#define COLOR_KEY 3
#define DEFAULT_COLOR 0xaaff00

static int32_t s_color = DEFAULT_COLOR;

void theme_load(void) {
  if (persist_exists(COLOR_KEY)) s_color = persist_read_int(COLOR_KEY);
}

void theme_set(int32_t color) {
  if (color == s_color) return;
  s_color = color;
  persist_write_int(COLOR_KEY, color);
}

GColor theme_color(void) { return PBL_IF_COLOR_ELSE(GColorFromHEX(s_color), GColorBlack); }

GColor theme_ink(void) { return PBL_IF_COLOR_ELSE(GColorBlack, GColorWhite); }
