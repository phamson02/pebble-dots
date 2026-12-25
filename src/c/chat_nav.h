#pragma once

#include "render.h"
#include "scroll.h"
#include "watch.h"

// How the buttons and a finger move through the chat. One of two files implements it:
// nav_pages.c turns whole pages, for a screen where text only fits at rest, and nav_scroll.c
// scrolls freely.

// Stands for an item that isn't a message.
enum {
  NONE = -1,
  // Your next message, shown only while picked.
  DRAFT = -2,
  // The top of the chat, with the hint for older messages.
  TOP = -3,
  // The end of the chat: your draft, the typing dots or an error.
  END = -4,
};

// What chat.c shares with the navigation, which moves the screen and picks items.
typedef struct {
  Scroll scroll;
  ChatLayout layout;
  Message messages[MAX_MESSAGES];
  int count;
  int picked;
  int choice;
  bool loaded;
  bool history_failed;
} Chat;

typedef enum {
  NavEnd,
  // As far down as the screen goes.
  NavBottom,
  NavNewest,
  // The question that was just sent.
  NavSent,
} NavTarget;

void nav_load(Chat* chat, Window* window, Layer* parent, ScrollHandlers handlers);
void nav_reset(void);
// Call these around the first layout of a loaded chat.
void nav_opening(void);
void nav_opened(void);
void nav_layout_changed(void);
// Messages from this index on moved by 1 or -1.
void nav_items_shifted(int index, int by);
void nav_area_changing(GRect area);
void nav_go(NavTarget target);
void nav_click(int step);
// Whether the screen rests far enough down to show this row.
bool nav_reaches(int16_t y);
// Whether the screen rests on the last exchange, or after it.
bool nav_at_latest(void);

// Implemented by chat.c for the navigation.
void chat_layout(void);
void chat_rested(void);
void chat_moved(void);
void chat_pick(int item);
int chat_selected(void);
bool chat_selectable(int item);
bool chat_visible(int item);
GRect chat_item_box(int item);
int chat_choice(void);
int chat_next_choice(int step);
GRect chat_choice_box(int item, int choice);
bool chat_can_talk(void);
bool chat_at_end(void);
void chat_load_older(void);
