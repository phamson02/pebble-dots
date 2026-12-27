#pragma once
#include <pebble.h>

void playback_start(uint16_t id);
void playback_receive(int id, int index, const uint8_t* data, int length, int error);
bool playback_active(void);
const char* playback_status(void);
void playback_cancel(void);

// Implemented by the watch UI.
void playback_command(uint16_t id, bool stop);
void playback_changed(void);
