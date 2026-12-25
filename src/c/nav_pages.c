#include "chat_nav.h"

#include "flow.h"
#include "util.h"
#include "voice.h"

#ifdef PBL_ROUND

// The screen always rests on one of the stops that the layout decides. This remembers which one,
// never its position, so the screen follows when the layout moves it.
typedef struct {
  int item;
  int16_t offset;
} Stop;

static Chat* s_chat;
static Stop s_stop = {.item = END};

static int16_t prv_stop_y(Stop stop) {
  return stop.item == END   ? s_chat->layout.end_home
         : stop.item == TOP ? 0
                            : s_chat->messages[stop.item].home + stop.offset;
}

// Finds the stop before or after this one. Pages of a long message come one by one.
static bool prv_next_stop(Stop* stop, int step) {
  const Message* messages = s_chat->messages;
  int i = stop->item == END ? s_chat->count : stop->item == TOP ? -1 : stop->item;
  if (stop->item >= 0) {
    const int16_t offset = stop->offset + step * messages[i].step;
    if (offset >= 0 && offset <= messages[i].last) {
      stop->offset = offset;
      return true;
    }
  }
  for (i += step; i >= 0 && i < s_chat->count; i += step) {
    if (messages[i].last < 0) continue;
    *stop = (Stop){.item = i, .offset = step < 0 ? messages[i].last : 0};
    return true;
  }
  const int edge = step < 0 ? TOP : END;
  if (stop->item == edge) return false;
  *stop = (Stop){.item = edge};
  return true;
}

static Stop prv_nearest_stop(int16_t y) {
  Stop nearest = {.item = END};
  Stop stop = nearest;
  while (prv_next_stop(&stop, -1)) {
    const int distance = abs(prv_stop_y(stop) - y);
    const int best = abs(prv_stop_y(nearest) - y);
    if (distance < best || (distance == best && stop.item != TOP)) nearest = stop;
  }
  return nearest;
}

// The layout can take a stop away, or change the length of its pages.
static void prv_keep_stop(void) {
  if (s_stop.item < 0) return;
  if (s_stop.item >= s_chat->count || s_chat->messages[s_stop.item].last < 0) {
    s_stop = prv_nearest_stop(scroll_rest(&s_chat->scroll));
    return;
  }
  const Message* message = &s_chat->messages[s_stop.item];
  s_stop.offset = MIN(s_stop.offset / message->step * message->step, message->last);
}

static int prv_stop_pick(Stop stop) {
  if (stop.item == END && s_chat->picked == DRAFT) return DRAFT;
  return chat_selectable(stop.item) ? stop.item : NONE;
}

static void prv_rest_on(Stop stop) {
  s_stop = stop;
  chat_pick(prv_stop_pick(stop));
}

// Several stops can share a position. A button has to move the screen or pick something else.
static bool prv_same_stop(Stop stop) {
  const int pick = prv_stop_pick(stop);
  return prv_stop_y(stop) == scroll_rest(&s_chat->scroll) &&
         (pick == NONE || pick == chat_selected());
}

// Moves the screen to the next stop, or picks something else on it. Swipes only move the screen.
static void prv_turn(int step, bool pick) {
  Stop stop = s_stop;
  bool found = prv_next_stop(&stop, step);
  while (found &&
         (pick ? prv_same_stop(stop) : prv_stop_y(stop) == scroll_rest(&s_chat->scroll))) {
    found = prv_next_stop(&stop, step);
  }
  if (found) prv_rest_on(stop);
  if (step > 0 && stop.item == END && chat_can_talk()) {
    s_stop = stop;
    chat_pick(DRAFT);
  }
  if (step < 0 && scroll_rest(&s_chat->scroll) == 0) chat_load_older();
}

static void prv_swiped(int step) { prv_turn(step, false); }

void nav_load(Chat* chat, Window* window, Layer* parent, ScrollHandlers handlers) {
  s_chat = chat;
  handlers.turned = prv_swiped;
  scroll_load(&chat->scroll, window, parent, handlers);
}

void nav_reset(void) { s_stop = (Stop){.item = END}; }

// Until the chat has loaded, its layout moves the screen at once.
void nav_opening(void) {
  const int last = s_chat->count - 1;
  if (!voice_open() && last >= 0 && !s_chat->messages[last].mine) s_stop = (Stop){.item = last};
  chat_layout();
}

void nav_opened(void) {}

void nav_layout_changed(void) {
  prv_keep_stop();
  scroll_to(&s_chat->scroll, prv_stop_y(s_stop), s_chat->loaded);
}

void nav_items_shifted(int index, int by) {
  // Older messages arrived above the top, so the screen stays with the message that was first.
  if (s_stop.item == TOP && by > 0 && index == 0 && s_chat->count > 1) s_stop = (Stop){.item = 0};
  if (s_stop.item >= index) s_stop.item += by;
}

void nav_area_changing(GRect area) {
  chat_layout();
  // Drawing an animation could interrupt the recording.
  if (voice_open()) scroll_to(&s_chat->scroll, scroll_rest(&s_chat->scroll), false);
  chat_rested();
}

void nav_go(NavTarget target) {
  const int last = s_chat->count - 1;
  const bool reply = target == NavNewest && !s_chat->messages[last].mine;
  s_stop = (Stop){.item = reply ? last : END};
  chat_layout();
}

void nav_click(int step) {
  const int choice = chat_next_choice(step);
  const int selected = chat_selected();

  if (choice >= 0) {
    const Message* message = &s_chat->messages[selected];
    const int16_t y = chat_choice_box(selected, choice).origin.y - message->home - PAGE_TOP;
    prv_rest_on((Stop){.item = selected, .offset = MAX(0, y) / message->step * message->step});
    s_chat->choice = choice;
    chat_rested();
    return;
  }
  if (step < 0 && chat_choice() == 0) {
    chat_pick(selected);
    return;
  }
  prv_turn(step, true);
}

bool nav_reaches(int16_t y) { return y <= scroll_rest(&s_chat->scroll) + PAGE_HEIGHT; }

bool nav_at_latest(void) {
  return scroll_rest(&s_chat->scroll) >= s_chat->layout.latest_y - END_Y;
}

#endif
