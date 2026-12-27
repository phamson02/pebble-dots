#pragma once

#include <pebble.h>

#define EYES_HEIGHT 24
#define EYES_WIDTH 48

typedef enum {
  EyesHidden = 0,
  EyesCalm,
  EyesAside,
  EyesShut,
} EyesMood;

void eyes_load(Layer* parent);
void eyes_unload(void);
void eyes_set(EyesMood mood, GPoint origin);
