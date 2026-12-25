#pragma once

#include <pebble.h>

void theme_load(void);
void theme_set(int32_t color);
// Your messages, and whatever is selected. Black on a black and white watch.
GColor theme_color(void);
// Text and drawings on top of theme_color.
GColor theme_ink(void);
