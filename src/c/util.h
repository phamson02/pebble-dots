#pragma once

#include <pebble.h>

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))

static inline int clamp(int value, int min, int max) { return MAX(min, MIN(value, max)); }

static inline void cancel_timer(AppTimer** timer) {
  if (*timer) app_timer_cancel(*timer);
  *timer = NULL;
}
