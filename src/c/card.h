#pragma once

#include <pebble.h>

#define CHOICE '\x1e'

bool card_found(const char* text);
int16_t card_draw(GContext* ctx, const char* text, GFont font, GRect box);
