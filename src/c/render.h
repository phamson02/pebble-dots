#pragma once

#include "chat_types.h"
#include "flow.h"

#define RECEIPT_HEIGHT 18
#define TYPING_HEIGHT 28
#define BUTTON_RADIUS 12
#define BUTTON_VISIBLE 8
#define FRAMES 24
// The row where the end of the chat rests on a round screen, above the Listening band.
#define END_Y (PBL_DISPLAY_HEIGHT - 118)
// A message that no layout has placed yet.
#define UNPLACED -1
// A message that the screen didn't show where it last rested.
#define NOT_SHOWN INT16_MIN

typedef struct {
  bool mine;
  bool cut;
  bool card;
  bool labelled;
  int32_t number;
  time_t time;
  char* text;
  char* reaction;
  int16_t full_height;
  // Round screens only: where the screen can rest on this message, from home to home + last in
  // steps. A message with a negative last shows along with the one after it.
  int16_t home;
  int16_t step;
  int16_t last;
  // Where the screen last rested on it, measured from its box.
  int16_t left;
  // The row it was measured at.
  int16_t measured_at;
  GRect box;
} Message;

typedef struct {
  bool new_shown;
  GRect draft_box;
  int16_t eyes_y;
  int16_t latest_y;
  int16_t end_y;
  // Where the screen rests on the end of the chat.
  int16_t end_home;
  int16_t bottom_y;
  int16_t height;
  int16_t full_height;
  int16_t cut_height;
  int16_t longest_uncut;
} ChatLayout;

typedef struct {
  GSize size;
  // The part of the screen that nothing covers.
  GRect port;
  State state;
  const char* error;
  const char* emoji;
  GBitmap* picture;
  int frame;
  int selected;
  int choice;
  int16_t top;
  int16_t rest;
  bool more;
  bool loading;
  bool history_failed;
  bool needs_setup;
  bool away;
  bool loaded;
  bool collapsed;
  Receipt receipt;
  bool dots;
  bool eyes;
  bool new_message;
  bool listening;
} ChatView;

GFont render_font(bool reply);
Message render_measure(bool mine, const char* text, int32_t number);
void render_init(ChatLayout* layout);
void render_layout(ChatLayout* layout, Message* messages, int count, const ChatView* view);
// Call this before the layout moves the screen, so that what it shows can slide away.
void render_remember(Message* messages, int count, const ChatView* view);
GPoint render_eyes_origin(const ChatLayout* layout, const ChatView* view);
// A round screen leaves out a question that it would cut off, and scraps of other replies.
bool render_shown(Page page, const Message* message, bool selected);
void render_chat(GContext* ctx, const ChatLayout* layout, const Message* messages, int count,
                 const ChatView* view);
void render_button(Layer* layer, GContext* ctx);
