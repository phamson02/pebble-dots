#include "card.h"

#include "metrics.h"
#include "theme.h"
#include "util.h"

#define FIELD '\x1f'
#define CHOICE '\x1e'
#define ICON_WIDTH 36
#define ROW_HEIGHT 48
#define ROW_INSET 20
// With the space above it.
#define CHOICE_HEIGHT 37
#define CHOICE_INSET 18
#define ROW_GAP 8
#define CHOICE_PADDING 8
#define CHOICE_RADIUS 8
#define CHOICE_COLOR PBL_IF_COLOR_ELSE(GColorLightGray, GColorWhite)

bool card_found(const char* text) { return strchr(text, FIELD) || strchr(text, CHOICE); }

// Rows start with FIELD on a new line. Choices come last, each after CHOICE.
static const char* prv_part_end(const char* text) {
  const bool row = *text == FIELD;
  do {
    text++;
  } while (*text && *text != CHOICE && (*text != '\n' || (!row && text[1] != FIELD)));
  return text;
}

// The caller frees the copy.
static char* prv_copy(const char* start, const char* end) {
  const size_t length = end - start;
  char* text = malloc(length + 1);
  if (!text) return NULL;
  memcpy(text, start, length);
  text[length] = '\0';
  return text;
}

static int16_t prv_draw_text(GContext* ctx, Page page, const char* start, const char* end,
                             GFont font, int16_t y) {
  char* text = prv_copy(start, end);
  if (!text) return 0;
  const int16_t height = flow_text(NULL, page, text, font, y, 0, GTextAlignmentLeft);
  if (ctx) {
    graphics_context_set_text_color(ctx, GColorBlack);
    flow_text(ctx, page, text, font, y, PBL_IF_ROUND_ELSE(height, 0), GTextAlignmentLeft);
  }
  free(text);
  return height;
}

static int16_t prv_draw_part(GContext* ctx, const char* start, const char* end, GFont font,
                             GRect box) {
  char* text = start < end ? prv_copy(start, end) : NULL;
  if (!text) return 0;
  box.size.h = TEXT_HEIGHT_MAX;
  const GSize size = graphics_text_layout_get_content_size(
      text, font, box, GTextOverflowModeWordWrap, GTextAlignmentLeft);
  if (ctx) {
    graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
  }
  free(text);
  return size.h;
}

// A row is one line: an emoji, a title and a detail, each after a FIELD. Returns its height.
static int16_t prv_draw_row(GContext* ctx, const char* row, const char* end, GFont font,
                            GRect box) {
  const char* title = strchr(row + 1, FIELD);
  const char* detail = title ? strchr(title + 1, FIELD) : NULL;
  if (!detail || detail > end) return 0;
  int16_t icon = 0;
  if (ctx) graphics_context_set_text_color(ctx, GColorBlack);
  if (title > row + 1) {
    icon = prv_draw_part(ctx, row + 1, title, fonts_get_system_font(FONT_KEY_GOTHIC_28), box);
    box.origin.x += ICON_WIDTH;
    box.size.w -= ICON_WIDTH;
  }
  int16_t height = prv_draw_part(ctx, title + 1, detail, font, box);
  box.origin.y += height;
  height +=
      prv_draw_part(ctx, detail + 1, end, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD), box);
  return MAX(icon, height);
}

// Returns the height of the choice, with the space above it.
static int16_t prv_draw_choice(GContext* ctx, const char* start, const char* end, GFont font,
                               GRect box, bool selected) {
  box.origin.y += TEXT_LIFT;
  const GRect inside = grect_inset(box, GEdgeInsets(0, CHOICE_PADDING));
  box.size.h = prv_draw_part(NULL, start, end, font, inside) + CHOICE_PADDING;
  if (ctx) {
    graphics_context_set_fill_color(ctx, selected ? theme_color() : CHOICE_COLOR);
    graphics_fill_rect(ctx, box, CHOICE_RADIUS, GCornersAll);
    if (selected || PBL_IF_BW_ELSE(true, false)) {
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, selected ? 3 : 1);
      graphics_draw_round_rect(ctx, box, CHOICE_RADIUS);
    }
    graphics_context_set_text_color(ctx, selected ? theme_ink() : GColorBlack);
    prv_draw_part(ctx, start, end, font, inside);
  }
  return TEXT_LIFT + box.size.h;
}

// Returns the height of the row or choice.
static int16_t prv_draw_item(GContext* ctx, const char* text, const char* end, GFont font,
                             GRect box, bool selected) {
  const int16_t height = *text == FIELD ? prv_draw_row(ctx, text, end, font, box)
                                        : prv_draw_choice(ctx, text + 1, end, font, box, selected);
  return MIN(height, ROW_HEIGHT_MAX);
}

// A row of the page that the screen is leaving stays until it has slid away.
static Page prv_shown_page(Page page, int16_t y, int16_t height) {
  return flow_shown(page, y, height) ? page : page_leaving(page);
}

int16_t card_draw(GContext* ctx, Page page, const char* text, GFont font, int16_t y, int selected,
                  GRect* selected_box) {
  // Not on the stack, which is small.
  static Page shown;
  static GRect box;
  const int16_t top = y;
  bool after_row = false;
  int choice = 0;

  while (*text) {
    const bool row = *text == FIELD;
    const char* end = prv_part_end(text);
    if (after_row) y += ROW_GAP;
    if (row || *text == CHOICE) {
      const int16_t inset = row ? ROW_INSET : CHOICE_INSET;
      const bool found = !row && choice++ == selected;
      int16_t height = 0;
      int16_t needed = row ? ROW_HEIGHT : CHOICE_HEIGHT;
      if (!row) y += GAP;
      // The circle decides the width, the width the height, and the height where there is room.
      while (needed > height) {
        height = needed;
        y = flow_place(page, y, height);
        box = flow_home_row(page, y, height, inset);
        needed = prv_draw_item(NULL, text, end, font, box, found);
      }
      shown = prv_shown_page(page, y, height);
      const int16_t home_width = box.size.w;
      // Where another message rests, the circle can be too narrow for the height measured at home.
      box = flow_row(page_at(shown.rest), y, height, inset);
      const bool visible =
          (ctx || found) && flow_shown(shown, y, height) &&
          (box.size.w >= home_width || prv_draw_item(NULL, text, end, font, box, found) <= height);
      if (found && selected_box) {
        // Navigation needs the position even when there is no tap target on this page.
        *selected_box =
            GRect(box.origin.x, y + TEXT_LIFT, box.size.w, visible ? height - TEXT_LIFT : 0);
      }
      if (ctx && visible) {
        box = flow_row(shown, y, height, inset);
        if (row && after_row) {
          const int16_t line = y + TEXT_LIFT - ROW_GAP / 2;
          graphics_context_set_stroke_color(ctx, GColorLightGray);
          graphics_context_set_stroke_width(ctx, 1);
          graphics_draw_line(ctx, GPoint(box.origin.x, line),
                             GPoint(box.origin.x + box.size.w, line));
        }
        prv_draw_item(ctx, text, end, font, box, found);
      }
      y += row ? needed : needed - TEXT_LIFT;
    } else {
      y += prv_draw_text(ctx, page, text, end, font, y);
    }
    after_row = row;
    text = end;
    while (*text == '\n') text++;
  }
  return y - top;
}

int card_choice_count(const char* text) {
  int count = 0;
  while ((text = strchr(text, CHOICE))) {
    text++;
    count++;
  }
  return count;
}

GRect card_choice_box(Page page, const char* text, GFont font, int16_t y, int choice) {
  GRect found = GRectZero;
  card_draw(NULL, page, text, font, y, choice, &found);
  return found;
}

// The caller frees the copy.
char* card_choice_text(const char* text, int choice) {
  for (; choice >= 0 && text; choice--) {
    text = strchr(text, CHOICE);
    if (text) text++;
  }
  if (!text) return NULL;
  const char* end = strchr(text, CHOICE);
  return prv_copy(text, end ? end : text + strlen(text));
}

void card_remove_choices(char* text) {
  char* choices = strchr(text, CHOICE);
  if (choices) *choices = '\0';
}
