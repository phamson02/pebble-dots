#include "chat_nav.h"

#include "metrics.h"
#include "util.h"
#include "voice.h"

#ifndef PBL_ROUND

static Chat* s_chat;

static void prv_scroll_to(int16_t y, bool animated) {
  scroll_to(&s_chat->scroll, y, animated);
  chat_rested();
}

static void prv_moved(void) {
  chat_moved();
  if (s_chat->loaded && !s_chat->history_failed && scroll_top(&s_chat->scroll) <= 0) {
    chat_load_older();
  }
}

static int prv_next_item(int step) {
  const int selected = chat_selected();
  const int count = s_chat->count;
  if (selected == NONE) return NONE;
  for (int i = (selected == DRAFT ? count : selected) + step; i >= 0 && i < count; i += step) {
    if (!s_chat->messages[i].mine) return i;
  }
  return NONE;
}

static void prv_reveal(GRect box, bool up) {
  const GRect port = voice_port(scroll_view(&s_chat->scroll));
  const int16_t top = scroll_rest(&s_chat->scroll);
  const int16_t start = box.origin.y - GAP - port.origin.y;
  const int16_t end = box.origin.y + box.size.h + GAP - port.origin.y - port.size.h;
  prv_scroll_to(up ? MIN(top, MAX(start, end)) : MAX(top, MIN(start, end)), true);
}

// Turns a page of a long reply at a whole line.
static void prv_turn_page(bool up) {
  const int selected = chat_selected();
  const GRect port = voice_port(scroll_view(&s_chat->scroll));
  int16_t y = scroll_rest(&s_chat->scroll) + port.origin.y + (up ? -port.size.h : port.size.h);
  if (selected < 0 || s_chat->messages[selected].card) {
    y += up ? SCROLL_OVERLAP : -SCROLL_OVERLAP;
  } else {
    const int16_t line = s_chat->layout.cut_height / 3;
    const int16_t offset = (y - s_chat->messages[selected].box.origin.y - TEXT_LIFT) % line;
    const int16_t part = offset < 0 ? offset + line : offset;
    y += up && part ? line - part : -part;
  }
  prv_scroll_to(y - port.origin.y, true);
}

void nav_load(Chat* chat, Window* window, Layer* parent, ScrollHandlers handlers) {
  s_chat = chat;
  handlers.moved = prv_moved;
  scroll_load(&chat->scroll, window, parent, handlers);
}

void nav_reset(void) {}

void nav_opening(void) {}

void nav_opened(void) {
  const ChatLayout* layout = &s_chat->layout;
  prv_scroll_to(voice_open() ? layout->end_home : layout->latest_y, false);
}

void nav_layout_changed(void) {}

void nav_items_shifted(int index, int by) {}

// The watch's Listening bar covers the bottom of the screen, so the chat gets shorter.
void nav_area_changing(GRect area) {
  const bool at_end = chat_at_end();
  scroll_set_frame(&s_chat->scroll, area);
  chat_layout();
  const int16_t rest = scroll_rest(&s_chat->scroll);
  prv_scroll_to(at_end ? MAX(rest, s_chat->layout.end_home) : rest, false);
}

static int16_t prv_target_y(NavTarget target) {
  const ChatLayout* layout = &s_chat->layout;
  const int16_t view = scroll_view(&s_chat->scroll).h;
  switch (target) {
    case NavEnd:
      return layout->end_home;
    case NavBottom:
      // Keeps your last question at the top of the screen.
      return layout->height;
    case NavNewest: {
      const int16_t y = s_chat->messages[s_chat->count - 1].box.origin.y;
      return MAX(layout->latest_y, MIN(y - view / 3, layout->end_y - view));
    }
    case NavSent:
      return MIN(layout->latest_y, MAX(scroll_rest(&s_chat->scroll), layout->end_home));
  }
  return 0;
}

void nav_go(NavTarget target) { prv_scroll_to(prv_target_y(target), true); }

void nav_click(int step) {
  const bool up = step < 0;
  const int choice = chat_next_choice(step);
  const bool leaving = up && chat_choice() == 0;
  const int next = leaving ? s_chat->picked : prv_next_item(step);
  const int16_t rest = scroll_rest(&s_chat->scroll);

  if (choice >= 0) {
    chat_pick(chat_selected());
    s_chat->choice = choice;
    prv_reveal(chat_choice_box(s_chat->picked, choice), up);
    return;
  }

  if (next >= 0 && chat_visible(next)) {
    chat_pick(next);
    GRect box = chat_item_box(next);
    box.origin.y += TEXT_LIFT;
    prv_reveal(box, up);
    return;
  }
  if (!up && rest + scroll_view(&s_chat->scroll).h >= s_chat->layout.height && chat_can_talk()) {
    chat_pick(DRAFT);
    nav_go(NavBottom);
    return;
  }
  if (up && s_chat->layout.new_shown) chat_pick(next);
  if (up && rest <= 0) chat_load_older();
  prv_turn_page(up);
}

bool nav_reaches(int16_t y) {
  return y <= scroll_rest(&s_chat->scroll) + scroll_view(&s_chat->scroll).h;
}

bool nav_at_latest(void) { return scroll_rest(&s_chat->scroll) >= s_chat->layout.latest_y; }

#endif
