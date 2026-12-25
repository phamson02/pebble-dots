#pragma once

#include "flow.h"

bool card_found(const char* text);
int16_t card_draw(GContext* ctx, Page page, const char* text, GFont font, int16_t y, int selected,
                  GRect* selected_box);
int card_choice_count(const char* text);
GRect card_choice_box(Page page, const char* text, GFont font, int16_t y, int choice);
char* card_choice_text(const char* text, int choice);
void card_remove_choices(char* text);
