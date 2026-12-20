#pragma once

#include "chat_types.h"

#define BUBBLE_COLOR GColorSpringBud
#define RECEIPT_HEIGHT 18
#define TYPING_HEIGHT 28
#define BUTTON_RADIUS 12
#define BUTTON_VISIBLE 8
#define FRAMES 24

typedef struct {
  bool mine;
  bool cut;
  bool card;
  bool labelled;
  int32_t number;
  time_t time;
  char* text;
  int16_t full_height;
  GRect box;
} Message;

typedef struct {
  bool new_shown;
  GRect new_box;
  int16_t eyes_y;
  int16_t latest_y;
  int16_t end_y;
  int16_t bottom_y;
  int16_t height;
  int16_t full_height;
  int16_t cut_height;
  int16_t longest_uncut;
} ChatLayout;

typedef struct {
  GSize size;
  State state;
  const char* error;
  const char* emoji;
  GBitmap* picture;
  int frame;
  int selected;
  int16_t top;
  bool more;
  bool loading;
  bool history_failed;
  bool needs_setup;
  bool loaded;
  bool collapsed;
  bool receipt;
  bool dots;
  bool eyes;
  bool new_message;
} ChatView;

GFont render_font(bool reply);
Message render_measure(bool mine, const char* text, int32_t number, int16_t width);
void render_init(ChatLayout* layout, int16_t width);
void render_layout(ChatLayout* layout, Message* messages, int count, const ChatView* view);
void render_chat(GContext* ctx, const ChatLayout* layout, const Message* messages, int count,
                 const ChatView* view);
void render_button(Layer* layer, GContext* ctx);
