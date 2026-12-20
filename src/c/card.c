#include "card.h"

#include "metrics.h"

#define FIELD '\x1f'
#define ICON_WIDTH 36
#define ROW_GAP 8
#define CHOICE_PADDING 8
#define CHOICE_RADIUS 8

bool card_found(const char* text) { return strchr(text, FIELD) || strchr(text, CHOICE); }

// Rows start with FIELD on a new line. Choices come last, each after CHOICE.
static const char* prv_part_end(const char* text) {
  const bool row = *text == FIELD;
  do {
    text++;
  } while (*text && *text != CHOICE && (*text != '\n' || (!row && text[1] != FIELD)));
  return text;
}

static int16_t prv_draw_part(GContext* ctx, const char* start, const char* end, GFont font,
                             GColor color, GRect box) {
  const size_t length = end - start;
  char* text = length ? malloc(length + 1) : NULL;
  if (!text) return 0;
  memcpy(text, start, length);
  text[length] = '\0';
  const GSize size = graphics_text_layout_get_content_size(
      text, font, box, GTextOverflowModeWordWrap, GTextAlignmentLeft);
  if (ctx) {
    graphics_context_set_text_color(ctx, color);
    graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
  }
  free(text);
  return size.h;
}

// A row is one line: an emoji, a title and a detail, each after a FIELD.
static int16_t prv_draw_row(GContext* ctx, const char* row, const char* end, GFont font,
                            GRect box) {
  const char* title = strchr(row + 1, FIELD);
  const char* detail = title ? strchr(title + 1, FIELD) : NULL;
  if (!detail || detail > end) return 0;
  if (title > row + 1) {
    prv_draw_part(ctx, row + 1, title, fonts_get_system_font(FONT_KEY_GOTHIC_28), GColorBlack, box);
    box.origin.x += ICON_WIDTH;
    box.size.w -= ICON_WIDTH;
  }
  const int16_t height = prv_draw_part(ctx, title + 1, detail, font, GColorBlack, box);
  box.origin.y += height;
  return height + prv_draw_part(ctx, detail + 1, end,
                                fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD), GColorBlack, box);
}

static int16_t prv_draw_choice(GContext* ctx, const char* start, const char* end, GFont font,
                               GRect box) {
  box.origin.y += TEXT_LIFT;
  const GRect inside = grect_inset(box, GEdgeInsets(0, CHOICE_PADDING));
  box.size.h = prv_draw_part(NULL, start, end, font, GColorBlack, inside) + CHOICE_PADDING;
  if (ctx) {
    graphics_context_set_fill_color(ctx, GColorLightGray);
    graphics_fill_rect(ctx, box, CHOICE_RADIUS, GCornersAll);
    prv_draw_part(ctx, start, end, font, GColorBlack, inside);
  }
  return box.size.h;
}

// Returns the height. Without a context, it only measures.
int16_t card_draw(GContext* ctx, const char* text, GFont font, GRect box) {
  const int16_t top = box.origin.y;
  bool after_row = false;

  while (*text) {
    const bool row = *text == FIELD;
    const char* end = prv_part_end(text);
    if (after_row) {
      box.origin.y += ROW_GAP;
      if (ctx && row) {
        const int16_t y = box.origin.y + TEXT_LIFT - ROW_GAP / 2;
        graphics_context_set_stroke_color(ctx, GColorLightGray);
        graphics_context_set_stroke_width(ctx, 1);
        graphics_draw_line(ctx, GPoint(box.origin.x, y), GPoint(box.origin.x + box.size.w, y));
      }
    }
    if (*text == CHOICE) {
      box.origin.y += GAP;
      box.origin.y += prv_draw_choice(ctx, text + 1, end, font, box);
    } else {
      box.origin.y += row ? prv_draw_row(ctx, text, end, font, box)
                          : prv_draw_part(ctx, text, end, font, GColorBlack, box);
    }
    after_row = row;
    text = end;
    while (*text == '\n') text++;
  }
  return box.origin.y - top;
}
