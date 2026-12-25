#pragma once

#include <pebble.h>

typedef struct {
  ClickConfigProvider click_config;
  // Rectangular screens only: the content moved, by a button or a finger.
  void (*moved)(void);
  // Round screens only: a finger swiped. The content stays still under it, because text that fits
  // the circle at rest would be cut off anywhere else. 1 is towards the end, and -1 is back.
  void (*turned)(int step);
  void (*tapped)(GPoint point);
} ScrollHandlers;

// The only owner of a scroll position. Read it through the functions below.
typedef struct {
  ScrollLayer* layer;
  ScrollHandlers handlers;
#ifdef PBL_ROUND
  // Moves the content in place of the scroll layer, which would follow a finger.
  Layer* pages;
  PropertyAnimation* animation;
  int16_t height;
#else
  // Moved by a finger, and not back at a target yet.
  bool loose;
#endif
  int16_t target;
  bool held;
  GPoint touched;
} Scroll;

void scroll_load(Scroll* scroll, Window* window, Layer* parent, ScrollHandlers handlers);
void scroll_unload(Scroll* scroll);
void scroll_appear(Scroll* scroll);
void scroll_disappear(Scroll* scroll);
void scroll_set_content(Scroll* scroll, Layer* content);
void scroll_resize(Scroll* scroll, int16_t height);
void scroll_set_frame(Scroll* scroll, GRect frame);
GSize scroll_view(const Scroll* scroll);
int16_t scroll_top(const Scroll* scroll);
int16_t scroll_rest(const Scroll* scroll);
void scroll_to(Scroll* scroll, int16_t y, bool animated);
void scroll_shift(Scroll* scroll, int16_t distance);
