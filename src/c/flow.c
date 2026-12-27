#include "flow.h"

#include "metrics.h"
#include "util.h"

#ifdef PBL_ROUND

#define RADIUS (PBL_DISPLAY_WIDTH / 2)
#define ARC_INSET 5
#define ARC_WIDTH 4
// Text that slides past the bar disappears before it touches it.
#define ARC_CLEARANCE 14
#define LINE_SIZE 192

static int16_t prv_on_page(int16_t y, int16_t start) {
  const int16_t offset = (y - start - PAGE_TOP) % PAGE_HEIGHT;
  return PAGE_TOP + (offset < 0 ? offset + PAGE_HEIGHT : offset);
}

static int16_t prv_half_chord(int32_t radius, int16_t screen_y) {
  const int32_t distance = screen_y - RADIUS;
  const int32_t square = radius * radius - distance * distance;
  int16_t root = 0;
  while ((root + 1) * (root + 1) <= square) root++;
  return root;
}

static int16_t prv_half_width(int16_t screen_y) { return prv_half_chord(RADIUS, screen_y); }

static GRect prv_row(int16_t start, int16_t y, int16_t height, int16_t inset) {
  const int16_t top = prv_on_page(y, start);
  const int16_t bottom = MIN(top + height, PAGE_BOTTOM);
  const int16_t half = MIN(prv_half_width(top), prv_half_width(bottom)) - inset;
  return GRect(RADIUS - half, y, 2 * half, height);
}

GRect flow_row(Page page, int16_t y, int16_t height, int16_t inset) {
  if (page.top == page.rest) return prv_row(page.rest, y, height, inset);
  const int16_t start = clamp(y - page.top, PAGE_TOP, PAGE_BOTTOM);
  const int16_t end = clamp(y + height - page.top, PAGE_TOP, PAGE_BOTTOM);
  const int16_t half = MIN(prv_half_width(start), prv_half_width(end)) - inset;
  return GRect(RADIUS - half, y, 2 * half, height);
}

GRect flow_home_row(Page page, int16_t y, int16_t height, int16_t inset) {
  return prv_row(page.home, y, height, inset);
}

// Moves a row that would be cut off to the next page.
int16_t flow_place(Page page, int16_t y, int16_t height) {
  const int16_t top = prv_on_page(y, page.home);
  if (top + height > ROWS_BOTTOM) return y + PAGE_HEIGHT - top + ROWS_TOP;
  return y + MAX(0, ROWS_TOP - top);
}

// Whether a row of another message fits on the screen too.
bool flow_shown(Page page, int16_t y, int16_t height) {
  const int16_t top = y - page.rest;
  return top >= ROWS_TOP && top + height <= ROWS_BOTTOM;
}

static GSize prv_text_size(const char* text, GFont font) {
  const GRect box = GRect(0, 0, INT16_MAX / 2, TEXT_HEIGHT_MAX);
  return graphics_text_layout_get_content_size(text, font, box, GTextOverflowModeWordWrap,
                                               GTextAlignmentLeft);
}

// Adds the next bytes of the text to the line if they fit. Returns whether they did.
static bool prv_add(char* line, const char* text, size_t length, GFont font, int16_t* width) {
  const size_t used = strlen(line);
  if (used + length >= LINE_SIZE) return false;
  memcpy(line + used, text, length);
  line[used + length] = '\0';
  const int16_t added = prv_text_size(line + used, font).w;
  if (added <= *width) {
    *width -= added;
    return true;
  }
  line[used] = '\0';
  return false;
}

// Fills a line by the watch's own rules, so the text doesn't change when the screen comes to rest.
// A word starts at a space or a hyphen, and is split if it is wider than the line. Returns the rest
// of the text.
static const char* prv_take_line(char* line, const char* text, GFont font, int16_t width) {
  line[0] = '\0';
  while (*text && *text != '\n') {
    const size_t word = 1 + strcspn(text + 1, " -\n");
    if (!prv_add(line, text, word, font, &width)) break;
    text += word;
  }
  if (*text == '\n') return text + 1;
  if (!*text) return text;
  if (*line) return text + strspn(text, " ");

  width -= prv_text_size("-", font).w;
  size_t letter;
  do {
    letter = 1;
    while ((text[letter] & 0xC0) == 0x80) letter++;
    if (!prv_add(line, text, letter, font, &width)) break;
    text += letter;
  } while (*text);
  // Always goes on, even if nothing fits.
  if (!*line) text += letter;
  strcat(line, "-");
  return text;
}

// The watch can only break lines for where they rest, so this does it for where they are now. Lines
// off the screen stay as they are on their own page.
static void prv_draw_sliding(GContext* ctx, Page page, const char* text, GFont font, int16_t y,
                             int16_t height, GTextAlignment alignment) {
  static char line[LINE_SIZE + 1];
  const int16_t line_height = prv_text_size("A\nA", font).h - prv_text_size("A", font).h;
  const int16_t last = PAGE_BOTTOM - line_height - (line_height + 4) / 5;
  const int16_t bottom = y + height;

  while (*text) {
    const int16_t on_page = prv_on_page(y, page.rest);
    if (on_page > last) y += PAGE_BOTTOM - on_page;
    const int16_t now = y - page.top;
    if (now >= PAGE_BOTTOM) return;
    const bool visible = now + line_height > PAGE_TOP;
    const int16_t row_y = visible ? clamp(now, PAGE_TOP, last) : prv_on_page(y, page.rest);
    const int16_t half = MIN(prv_half_chord(RADIUS - TEXT_INSET, row_y + line_height / 2),
                             prv_half_chord(RADIUS - TEXT_INSET, row_y + line_height));
    const GRect row = GRect(RADIUS - half, y, 2 * half, line_height);

    y += line_height;
    const int16_t next = prv_on_page(y, page.rest);
    const int16_t next_y = next > last ? y + PAGE_BOTTOM - next : y;
    const bool ends = height && next_y + line_height > bottom;
    if (!ends) text = prv_take_line(line, text, font, row.size.w);
    if (visible) {
      graphics_draw_text(ctx, ends ? text : line, font, row, GTextOverflowModeTrailingEllipsis,
                         alignment, NULL);
    }
    if (ends) return;
  }
}

// Without a context, it only measures, and returns the height. A height of 0 shows all of the text.
int16_t flow_text(GContext* ctx, Page page, const char* text, GFont font, int16_t y, int16_t height,
                  GTextAlignment alignment) {
  if (ctx && page.top != page.rest) {
    prv_draw_sliding(ctx, page, text, font, y, height, alignment);
    return height;
  }
  const GRect box = GRect(0, y, PBL_DISPLAY_WIDTH, height ? height : TEXT_HEIGHT_MAX);
  const GTextOverflowMode overflow =
      height ? GTextOverflowModeTrailingEllipsis : GTextOverflowModeWordWrap;
  GTextAttributes* shape = graphics_text_attributes_create();
  graphics_text_attributes_enable_screen_text_flow(shape, TEXT_INSET);
  graphics_text_attributes_enable_paging(shape, GPoint(0, y - (ctx ? page.rest : page.home)),
                                         GRect(0, PAGE_TOP, PBL_DISPLAY_WIDTH, PAGE_HEIGHT));
  if (ctx) {
    graphics_draw_text(ctx, text, font, box, overflow, alignment, shape);
  } else {
    height = graphics_text_layout_get_content_size_with_attributes(text, font, box, overflow,
                                                                   alignment, shape)
                 .h;
  }
  graphics_text_attributes_destroy(shape);
  return height;
}

static int32_t prv_edge_angle(int16_t screen_y) {
  return 3 * TRIG_MAX_ANGLE / 4 -
         (int16_t)atan2_lookup(screen_y - RADIUS, prv_half_width(screen_y));
}

void flow_bar(GContext* ctx, Page page, int16_t y, int16_t height, GColor color) {
  const int16_t top = page.top;
  const int16_t start = MAX(y - top, PAGE_TOP);
  const int16_t end = MIN(y + height - top, PAGE_BOTTOM);
  if (start >= end) return;
  const GRect screen = GRect(0, top, PBL_DISPLAY_WIDTH, PBL_DISPLAY_HEIGHT);
  const GRect circle =
      GRect(ARC_INSET, top + ARC_INSET, 2 * (RADIUS - ARC_INSET), 2 * (RADIUS - ARC_INSET));
  if (top != page.rest) {
    // Goes on past the end of a bar that fills the page, or the text would get wider there.
    const int32_t from = end == PAGE_BOTTOM ? TRIG_MAX_ANGLE / 2 : prv_edge_angle(end);
    const int32_t to = start == PAGE_TOP ? TRIG_MAX_ANGLE : prv_edge_angle(start);
    graphics_context_set_fill_color(ctx, GColorWhite);
    graphics_fill_radial(ctx, screen, GOvalScaleModeFitCircle, ARC_CLEARANCE, from, to);
  }
  graphics_context_set_fill_color(ctx, color);
  graphics_fill_radial(ctx, circle, GOvalScaleModeFitCircle, ARC_WIDTH, prv_edge_angle(end),
                       prv_edge_angle(start));
}

// Hides the parts of other pages that show at the top and bottom of the screen.
void flow_mask(GContext* ctx, int16_t top) {
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, GRect(0, top, PBL_DISPLAY_WIDTH, PAGE_TOP), 0, GCornerNone);
  graphics_fill_rect(ctx, GRect(0, top + PAGE_BOTTOM, PBL_DISPLAY_WIDTH, PAGE_TOP), 0, GCornerNone);
}

#else

#define BAR_X 3
#define BAR_WIDTH 3

GRect flow_row(Page page, int16_t y, int16_t height, int16_t inset) {
  return GRect(MARGIN, y, PBL_DISPLAY_WIDTH - 2 * MARGIN, height);
}

GRect flow_home_row(Page page, int16_t y, int16_t height, int16_t inset) {
  return flow_row(page, y, height, inset);
}

int16_t flow_place(Page page, int16_t y, int16_t height) { return y; }

bool flow_shown(Page page, int16_t y, int16_t height) { return true; }

int16_t flow_text(GContext* ctx, Page page, const char* text, GFont font, int16_t y, int16_t height,
                  GTextAlignment alignment) {
  const GRect box = flow_row(page, y, height ? height : TEXT_HEIGHT_MAX, TEXT_INSET);
  const GTextOverflowMode overflow =
      height ? GTextOverflowModeTrailingEllipsis : GTextOverflowModeWordWrap;
  if (!ctx) {
    return graphics_text_layout_get_content_size(text, font, box, overflow, alignment).h;
  }
  graphics_draw_text(ctx, text, font, box, overflow, alignment, NULL);
  return height;
}

void flow_bar(GContext* ctx, Page page, int16_t y, int16_t height, GColor color) {
  graphics_context_set_fill_color(ctx, color);
  graphics_fill_rect(ctx, GRect(BAR_X, y, BAR_WIDTH, height), 1, GCornersAll);
}

void flow_mask(GContext* ctx, int16_t top) {}

#endif
