#include "render.h"

#include "card.h"
#include "eyes.h"
#include "metrics.h"
#include "theme.h"

#define SMALL_COLOR GColorDarkGray
#define TYPING_COLOR GColorLightGray
#define BAR_COLOR GColorLightGray
#define ERROR_COLOR GColorDarkCandyAppleRed
#define LOADING_HEIGHT 20
#define LABEL_HEIGHT 20
#define LABEL_AFTER_S SECONDS_PER_HOUR
#define TIME_X (MARGIN + EYES_WIDTH + 6)
#define BAR_X 3
#define BAR_WIDTH 3
#define BUBBLE_PADDING 8
#define BUBBLE_INDENT 20
#define BUBBLE_RADIUS 8
#define TICK_WIDTH 10
#define TYPING_WIDTH 54
#define EMPTY_COLOR GColorLightGray
#define EMPTY_BUBBLE_HEIGHT 28
#define EMPTY_LINE_HEIGHT 12
#define EMPTY_LINE_STEP 24
#define NEW_LABEL "New message"
#define NEW_PADDING 4
#define NEW_CORNER 8
#define NEW_TAIL 9

#define MAX(a, b) ((a) > (b) ? (a) : (b))

GFont render_font(bool reply) {
  static const char* const labels[] = {FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_18_BOLD,
                                       FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_24_BOLD};
  // One size below Emery's notification body text.
  static const char* const body[] = {
      [PreferredContentSizeSmall] = FONT_KEY_GOTHIC_14_BOLD,
      [PreferredContentSizeMedium] = FONT_KEY_GOTHIC_18_BOLD,
      [PreferredContentSizeLarge] = FONT_KEY_GOTHIC_24_BOLD,
      [PreferredContentSizeExtraLarge] = FONT_KEY_GOTHIC_28_BOLD,
  };
  return fonts_get_system_font((reply ? body : labels)[preferred_content_size()]);
}

static GSize prv_measure(const char* text, GFont font, int16_t width) {
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, width, TEXT_HEIGHT_MAX),
                                               GTextOverflowModeWordWrap, GTextAlignmentLeft);
}

static GRect prv_box(bool mine, const char* text, int16_t view_width) {
  const int16_t width = view_width - 2 * MARGIN;

  if (mine) {
    const GSize size =
        prv_measure(text, render_font(false), width - BUBBLE_INDENT - 2 * BUBBLE_PADDING);
    const int16_t bubble_width = size.w + 2 * BUBBLE_PADDING;
    return GRect(view_width - MARGIN - bubble_width, 0, bubble_width, size.h + BUBBLE_PADDING);
  }
  const GRect box = GRect(MARGIN, 0, width, TEXT_HEIGHT_MAX);
  const int16_t height = card_found(text) ? card_draw(NULL, text, render_font(true), box, -1)
                                          : prv_measure(text, render_font(true), width).h;
  return GRect(MARGIN, 0, width, height);
}

Message render_measure(bool mine, const char* text, int32_t number, int16_t width) {
  const GRect box = prv_box(mine, text, width);
  return (Message){
      .mine = mine,
      .card = !mine && card_found(text),
      .number = number,
      .full_height = box.size.h,
      .box = box,
  };
}

void render_init(ChatLayout* layout, int16_t width) {
  layout->cut_height = prv_measure("A\nA\nA", render_font(true), width).h;
  layout->longest_uncut = prv_measure("A\nA\nA\nA\nA", render_font(true), width).h;
}

void render_layout(ChatLayout* layout, Message* messages, int count, const ChatView* view) {
  const GSize window = view->size;
  int16_t y = GAP + (view->more ? LOADING_HEIGHT : 0);
  int latest = 0;
  time_t previous = 0;

  for (int i = 1; i < count; i++) {
    if (messages[i].mine && !messages[i - 1].mine) {
      latest = i;
    }
  }
  layout->latest_y = 0;
  layout->full_height = 0;
  for (int i = 0; i < count; i++) {
    Message* message = &messages[i];
    message->cut = !message->mine && !message->card && (i < latest || view->collapsed) &&
                   message->full_height > layout->longest_uncut;
    message->box.size.h = message->cut ? layout->cut_height : message->full_height;
    if (message->mine && i == latest) {
      layout->latest_y = y - GAP;
    }
    message->labelled = message->time >= previous + LABEL_AFTER_S;
    if (message->labelled) y += LABEL_HEIGHT;
    if (message->time) previous = message->time;
    message->box.origin.y = message->mine ? y : y - TEXT_LIFT;
    y += message->box.size.h + GAP;
    layout->full_height += message->full_height + GAP;
  }

  if (view->receipt) {
    y += RECEIPT_HEIGHT;
  }
  layout->end_y = y;
  if (view->dots) {
    y += TYPING_HEIGHT + GAP;
  } else if (view->state == StateFailed) {
    y += prv_measure(view->error, render_font(false), window.w - 2 * MARGIN).h + GAP;
  }
  layout->new_shown = view->new_message;
  if (view->eyes) {
    layout->eyes_y = y;
    y += EYES_HEIGHT + GAP;
  }
  if (layout->new_shown) {
    const int16_t height = prv_box(true, NEW_LABEL, window.w).size.h + 2 * NEW_PADDING + NEW_TAIL;
    y = MAX(y, layout->latest_y + window.h - height - GAP);
    layout->new_box = GRect(MARGIN, y, window.w - 2 * MARGIN, height);
    y += layout->new_box.size.h + GAP;
  }
  layout->bottom_y = y;
  layout->height = MAX(y, layout->latest_y + window.h);
}

static void prv_draw_text(GContext* ctx, const char* text, GFont font, GRect box, GColor color,
                          GTextAlignment alignment) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, alignment, NULL);
}

static void prv_draw_receipt(GContext* ctx, const ChatView* view, int16_t right, int16_t y) {
  static const char* const LABELS[] = {
      [StateSending] = "Sending…",
      [StateSent] = "Sent",
      [StateTyping] = "Read",
      [StatePolling] = "Sent",
  };
  const int ticks = view->state == StateSending ? 0 : view->state == StateTyping ? 2 : 1;

  graphics_context_set_stroke_color(ctx, SMALL_COLOR);
  graphics_context_set_stroke_width(ctx, 2);
  if (view->state == StatePolling) {
    const int32_t angle = TRIG_MAX_ANGLE * view->frame / FRAMES;
    graphics_draw_arc(ctx, GRect(right - 12, y + 5, 10, 10), GOvalScaleModeFitCircle,
                      angle, angle + 3 * TRIG_MAX_ANGLE / 4);
    right -= 16;
  }
  for (int i = 0; i < ticks; i++) {
    const GPoint corner = GPoint(right - 7 - i * 5, y + 13);
    graphics_draw_line(ctx, GPoint(corner.x - 3, corner.y - 3), corner);
    graphics_draw_line(ctx, corner, GPoint(corner.x + 6, corner.y - 7));
  }
  if (ticks) {
    right -= TICK_WIDTH + 5 * ticks;
  }
  prv_draw_text(ctx, LABELS[view->state], fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                GRect(0, y, right, RECEIPT_HEIGHT), SMALL_COLOR, GTextAlignmentRight);
}

static void prv_draw_typing(GContext* ctx, const ChatView* view, int16_t y) {
  const bool mine = view->state == StateTranscribing;
  const int16_t x = mine ? view->size.w - MARGIN - TYPING_WIDTH : MARGIN;
  const GRect box = GRect(x, y, TYPING_WIDTH, TYPING_HEIGHT);

  graphics_context_set_fill_color(ctx, mine ? theme_color() : TYPING_COLOR);
  graphics_fill_rect(ctx, box, BUBBLE_RADIUS,
                     GCornersAll & ~(mine ? GCornerBottomRight : GCornerBottomLeft));
  if (view->emoji[0] && !mine) {
    const int16_t bounce = sin_lookup(TRIG_MAX_ANGLE * 2 * view->frame / FRAMES) * 2 / TRIG_MAX_RATIO;
    prv_draw_text(ctx, view->emoji, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                  GRect(box.origin.x, y + bounce, box.size.w, box.size.h), GColorBlack,
                  GTextAlignmentCenter);
    return;
  }
  graphics_context_set_fill_color(ctx, GColorBlack);
  for (int i = 0; i < 3; i++) {
    const int32_t angle = TRIG_MAX_ANGLE * (2 * view->frame - 4 * i) / FRAMES;
    const int16_t lift = MAX(0, sin_lookup(angle)) * 5 / TRIG_MAX_RATIO;
    graphics_fill_circle(ctx, GPoint(box.origin.x + 14 + 13 * i, y + TYPING_HEIGHT / 2 + 1 - lift),
                         3);
  }
}

static void prv_draw_reply(GContext* ctx, const Message* message, bool selected, int choice) {
  const GRect box = message->box;
  const GRect bar = GRect(BAR_X, box.origin.y + TEXT_LIFT, BAR_WIDTH, box.size.h);

  graphics_context_set_fill_color(ctx, selected ? GColorBlack : BAR_COLOR);
  graphics_fill_rect(ctx, bar, 1, GCornersAll);
  if (message->card) {
    card_draw(ctx, message->text, render_font(true), box, selected ? choice : -1);
    return;
  }
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, message->text, render_font(true), box,
                     message->cut ? GTextOverflowModeTrailingEllipsis : GTextOverflowModeWordWrap,
                     GTextAlignmentLeft, NULL);
}

static const char* prv_time_format(void) { return clock_is_24h_style() ? "%H:%M" : "%l:%M %p"; }

static void prv_draw_label(GContext* ctx, time_t time, GRect box) {
  const time_t today = time_start_of_today();
  const char* day = time >= today                         ? "Today"
                    : time >= today - SECONDS_PER_DAY     ? "Yesterday"
                    : time >= today - 6 * SECONDS_PER_DAY ? "%a"
                                                          : "%e %b";
  char format[24];
  char label[32];

  snprintf(format, sizeof(format), "%s %s", day, prv_time_format());
  strftime(label, sizeof(label), format, localtime(&time));
  prv_draw_text(ctx, label, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD), box, SMALL_COLOR,
                GTextAlignmentCenter);
}

static void prv_draw_time(GContext* ctx, time_t time, int16_t y, int16_t width) {
  char text[12];
  if (!time) return;
  strftime(text, sizeof(text), prv_time_format(), localtime(&time));
  prv_draw_text(ctx, text, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                GRect(TIME_X, y, width - TIME_X, EYES_HEIGHT), SMALL_COLOR, GTextAlignmentLeft);
}

static void prv_draw_new(GContext* ctx, GRect box, bool selected) {
  const int16_t w = box.size.w;
  const int16_t h = box.size.h - NEW_TAIL;
  const int16_t c = NEW_CORNER;
  GPoint points[] = {
      {c, 0},      {w - c, 0},         {w, c},      {w, h - c}, {w - c, h}, {w - 20, h},
      {w - 20, h + NEW_TAIL}, {w - 30, h}, {c, h}, {0, h - c}, {0, c},
  };
  GPath shape = {.num_points = ARRAY_LENGTH(points), .points = points, .offset = box.origin};

  graphics_context_set_fill_color(ctx, theme_color());
  gpath_draw_filled(ctx, &shape);
  if (selected) {
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 3);
    gpath_draw_outline(ctx, &shape);
  }
  prv_draw_text(ctx, NEW_LABEL, render_font(false),
                GRect(box.origin.x, box.origin.y + NEW_PADDING, w, h), GColorBlack,
                GTextAlignmentCenter);
}

static void prv_draw_setup(GContext* ctx, GSize view, GBitmap* icon) {
  const GSize picture = gbitmap_get_bounds(icon).size;
  const GRect box =
      GRect((view.w - picture.w) / 2, view.h / 2 - picture.h + 12, picture.w, picture.h);

  graphics_context_set_compositing_mode(ctx, GCompOpSet);
  graphics_draw_bitmap_in_rect(ctx, icon, box);
  prv_draw_text(ctx, "To connect, open Dots settings in the Pebble app", render_font(false),
                GRect(MARGIN, view.h / 2 + 24, view.w - 2 * MARGIN, view.h / 2 - 24), GColorBlack,
                GTextAlignmentCenter);
}

static void prv_draw_loading(GContext* ctx, int16_t width) {
  const int16_t full = width - 2 * MARGIN;
  const int16_t lines[] = {full, full * 9 / 10, full / 2};
  const GRect bubble =
      GRect(width / 2, GAP + LABEL_HEIGHT, width / 2 - MARGIN, EMPTY_BUBBLE_HEIGHT);
  const int16_t y = bubble.origin.y + bubble.size.h + 2 * GAP;

  graphics_context_set_fill_color(ctx, EMPTY_COLOR);
  graphics_fill_rect(ctx, bubble, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomRight);
  for (int i = 0; i < (int)ARRAY_LENGTH(lines); i++) {
    graphics_fill_rect(ctx, GRect(MARGIN, y + i * EMPTY_LINE_STEP, lines[i], EMPTY_LINE_HEIGHT),
                       EMPTY_LINE_HEIGHT / 2, GCornersAll);
  }
}

void render_chat(GContext* ctx, const ChatLayout* layout, const Message* messages, int count,
                 const ChatView* view) {
  const GSize size = view->size;
  const int16_t top = view->top;

  if (view->more) {
    const char* hint = view->history_failed ? "Up to retry history" : "Up for older messages";
    prv_draw_text(ctx, view->loading ? "Loading…" : hint,
                  fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                  GRect(0, GAP / 2, size.w, LOADING_HEIGHT), SMALL_COLOR, GTextAlignmentCenter);
  }
  if (view->needs_setup && !count && view->state == StateIdle) {
    prv_draw_setup(ctx, size, view->picture);
    return;
  }
  if (!view->loaded && !count && view->state == StateIdle) prv_draw_loading(ctx, size.w);
  const int selected = view->selected;
  for (int i = 0; i < count; i++) {
    const Message* message = &messages[i];
    const GRect box = message->box;
    if (box.origin.y + box.size.h < top || box.origin.y - LABEL_HEIGHT > top + size.h) {
      continue;
    }
    if (message->labelled) {
      const int16_t y = box.origin.y + (message->mine ? 0 : TEXT_LIFT) - LABEL_HEIGHT;
      prv_draw_label(ctx, message->time, GRect(0, y, size.w, LABEL_HEIGHT));
    }
    if (message->mine) {
      graphics_context_set_fill_color(ctx, theme_color());
      graphics_fill_rect(ctx, box, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomRight);
      prv_draw_text(ctx, message->text, render_font(false),
                    GRect(box.origin.x + BUBBLE_PADDING, box.origin.y,
                          box.size.w - 2 * BUBBLE_PADDING, box.size.h),
                    GColorBlack, GTextAlignmentLeft);
    } else {
      prv_draw_reply(ctx, message, i == selected, view->choice);
    }
  }

  if (view->eyes) prv_draw_time(ctx, messages[count - 1].time, layout->eyes_y, size.w);
  if (layout->new_shown) prv_draw_new(ctx, layout->new_box, selected == count);
  if (view->receipt) {
    prv_draw_receipt(ctx, view, size.w - MARGIN, layout->end_y - RECEIPT_HEIGHT - GAP);
  }
  if (view->dots) {
    prv_draw_typing(ctx, view, layout->end_y);
  } else if (view->state == StateFailed) {
    prv_draw_text(ctx, view->error, render_font(false),
                  GRect(MARGIN, layout->end_y - TEXT_LIFT, size.w - 2 * MARGIN, size.h), ERROR_COLOR,
                  GTextAlignmentRight);
  }
}

void render_button(Layer* layer, GContext* ctx) {
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_circle(ctx, GPoint(BUTTON_RADIUS, BUTTON_RADIUS), BUTTON_RADIUS);
}
