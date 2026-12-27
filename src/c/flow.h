#pragma once

#include <pebble.h>

// Fits content to the screen's shape. A round screen shows whole pages, and each line or row is
// as wide as the circle is there.
#define PAGE_TOP PBL_IF_ROUND_ELSE(14, 0)
#define PAGE_HEIGHT (PBL_DISPLAY_HEIGHT - 2 * PAGE_TOP)
#define PAGE_BOTTOM (PAGE_TOP + PAGE_HEIGHT)
// Rows need more width than the top and bottom of a circle have.
#define ROWS_TOP 36
#define ROWS_BOTTOM (PBL_DISPLAY_HEIGHT - 28)
#define TEXT_INSET 16
// A row can't go on to the next page, so the rest of a taller one is cut off.
#define ROW_HEIGHT_MAX PBL_IF_ROUND_ELSE(ROWS_BOTTOM - ROWS_TOP, TEXT_HEIGHT_MAX)

// Scroll positions: where the content's pages start, where the screen comes to rest, and where it
// is now. Sizes are measured at home, so they never change while the screen moves. Drawing follows
// the screen: while it slides, rows and lines fit the circle where they are now. `left` is where
// the screen last rested on the content. A rectangular screen has no pages, and ignores all of
// them.
typedef struct {
  int16_t home;
  int16_t rest;
  int16_t left;
  int16_t top;
} Page;

static inline Page page_still(int16_t home, int16_t rest) {
  return (Page){.home = home, .rest = rest, .left = rest, .top = rest};
}

static inline Page page_moving(int16_t home, int16_t rest, int16_t top) {
  return (Page){.home = home, .rest = rest, .left = rest, .top = top};
}

// For content that is measured, or drawn while the screen rests at its home.
static inline Page page_at(int16_t home) { return page_still(home, home); }

// For content that has no place where the screen will rest, so it slides away as it was.
static inline Page page_leaving(Page page) {
  page.rest = page.left;
  return page;
}

GRect flow_row(Page page, int16_t y, int16_t height, int16_t inset);
GRect flow_home_row(Page page, int16_t y, int16_t height, int16_t inset);
int16_t flow_place(Page page, int16_t y, int16_t height);
bool flow_shown(Page page, int16_t y, int16_t height);
int16_t flow_text(GContext* ctx, Page page, const char* text, GFont font, int16_t y, int16_t height,
                  GTextAlignment alignment);
// These stay at the edge of the screen while a page slides. Draw the bar last.
void flow_bar(GContext* ctx, Page page, int16_t y, int16_t height, GColor color);
void flow_mask(GContext* ctx, int16_t top);
