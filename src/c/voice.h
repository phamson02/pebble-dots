#pragma once

#include <pebble.h>

void voice_load(Window* window, void (*time_up)(void));
void voice_unload(void);
void voice_start(void);
bool voice_send(void);
void voice_close(void);
bool voice_open(void);
// The part of a view that is free for the chat. While you talk, it lies between the hint and the
// Listening bar.
GRect voice_port(GSize view);
