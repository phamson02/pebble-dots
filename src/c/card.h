#pragma once

#include <pebble.h>

bool card_found(const char* text);
int16_t card_draw(GContext* ctx, const char* text, GFont font, GRect box, int selected);
int card_choice_count(const char* text);
GRect card_choice_box(const char* text, GFont font, GRect box, int choice);
char* card_choice_text(const char* text, int choice);
void card_remove_choices(char* text);
