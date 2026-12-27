#include "render.h"

#include "card.h"
#include "eyes.h"
#include "flow.h"
#include "metrics.h"
#include "profile.h"
#include "theme.h"
#include "util.h"

#define SMALL_COLOR GColorDarkGray
#define TYPING_COLOR PBL_IF_COLOR_ELSE(GColorLightGray, GColorBlack)
#define TYPING_INK PBL_IF_COLOR_ELSE(GColorBlack, GColorWhite)
#define BAR_COLOR GColorLightGray
#define ERROR_COLOR GColorDarkCandyAppleRed
#define LOADING_HEIGHT 20
#define LABEL_HEIGHT 20
#define LABEL_AFTER_S SECONDS_PER_HOUR
// "Can't reach" has to fit next to the eyes.
#define AWAY_FONT (PBL_DISPLAY_WIDTH < 180 ? FONT_KEY_GOTHIC_14_BOLD : FONT_KEY_GOTHIC_18_BOLD)
#define AWAY_LINE (PBL_DISPLAY_WIDTH < 180 ? 14 : 18)
#define TIME_GAP 6
#define BUBBLE_PADDING 8
#define BUBBLE_WIDTH 160
#define BUBBLE_RADIUS 8
#define BUBBLE_INSET 13
#define TICK_WIDTH 10
#define REACTION_HEIGHT 24
#define TYPING_WIDTH 54
#define EMPTY_COLOR GColorLightGray
#define EMPTY_BUBBLE_HEIGHT 28
#define EMPTY_LINE_HEIGHT 12
#define EMPTY_LINE_STEP 24
#define NEW_LABEL "New message"
#define DRAFT_BORDER 2
#define DRAFT_FRAME 3

// Where a round screen rests: a new question near the top, an older one in the middle. Rows are
// measured from the edge that they have to clear.
#define QUESTION_ROW 26
#define NEW_QUESTION_Y 34
#define OLD_QUESTION_Y ((PBL_DISPLAY_HEIGHT - QUESTION_ROW) / 2)
#define OLD_EXCHANGE_HEIGHT MIN(4 * QUESTION_ROW, ROWS_BOTTOM - OLD_QUESTION_Y)
#define QUESTION_MAX_HEIGHT 64
#define REPLY_MIN_HEIGHT 48
#define TALL_QUESTION_STEP (PAGE_HEIGHT - 72)
// The last row can rest this low before the chat has to move for it.
#define END_Y_MAX (PBL_DISPLAY_HEIGHT - 96)
#define DOTS_Y_MAX (PBL_DISPLAY_HEIGHT - 60)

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

static GSize prv_bubble_size(const char* text) {
  // A new question fits above its reply, where a circle is narrow.
  const int16_t row = flow_row(page_at(0), NEW_QUESTION_Y, 0, BUBBLE_INSET).size.w;
  const GSize size =
      prv_measure(text, render_font(false), MIN(BUBBLE_WIDTH, row) - 2 * BUBBLE_PADDING);
  return GSize(size.w + 2 * BUBBLE_PADDING, size.h + BUBBLE_PADDING);
}

// Your messages keep to the right. A tall one goes in the middle of a round screen, where all of
// its rows fit.
static GRect prv_right(Page page, int16_t y, GSize size) {
#ifdef PBL_ROUND
  if (size.h > QUESTION_MAX_HEIGHT) {
    return GRect((PBL_DISPLAY_WIDTH - size.w) / 2, y, size.w, size.h);
  }
#endif
  const GRect row = flow_row(page, y, size.h, BUBBLE_INSET);
  return GRect(row.origin.x + row.size.w - size.w, y, size.w, size.h);
}

static int16_t prv_reply_height(Page page, const char* text, int16_t y) {
  return card_found(text)
             ? card_draw(NULL, page, text, render_font(true), y, -1, NULL)
             : flow_text(NULL, page, text, render_font(true), y, 0, GTextAlignmentLeft);
}

Message render_measure(bool mine, const char* text, int32_t number) {
  const int16_t y = NEW_QUESTION_Y + QUESTION_ROW;
  const GSize size = mine ? prv_bubble_size(text) : GSize(0, prv_reply_height(page_at(0), text, y));
  return (Message){
      .mine = mine,
      .card = !mine && card_found(text),
      .number = number,
      .full_height = size.h,
      .left = NOT_SHOWN,
      .measured_at = y,
      .box = {.origin = {.y = UNPLACED}, .size = size},
  };
}

void render_init(ChatLayout* layout) {
  layout->cut_height = prv_measure("A\nA\nA", render_font(true), TEXT_HEIGHT_MAX).h;
  layout->longest_uncut = PBL_IF_ROUND_ELSE(
      layout->cut_height, prv_measure("A\nA\nA\nA\nA", render_font(true), TEXT_HEIGHT_MAX).h);
}

#ifdef PBL_ROUND
// The circle decides how wide each line is, so a reply's height depends on where the screen rests.
static void prv_place_reply(const ChatLayout* layout, Message* reply, const Message* before,
                            bool old, bool may_cut) {
  const int16_t y = reply->box.origin.y;
  const bool asked = before && before->mine && before->full_height <= QUESTION_MAX_HEIGHT;
  const int16_t question_y = asked ? before->box.origin.y : y - QUESTION_ROW;

  reply->home = MAX(0, question_y - NEW_QUESTION_Y);
  if (reply->measured_at != y - reply->home) {
    reply->measured_at = y - reply->home;
    reply->full_height = prv_reply_height(page_at(reply->home), reply->text, y);
  }
  reply->cut = may_cut && !reply->card && reply->full_height > layout->longest_uncut;
  reply->box.size.h = reply->cut ? layout->cut_height : reply->full_height;
  if (!old || y + reply->box.size.h - question_y > OLD_EXCHANGE_HEIGHT) return;

  const int16_t middle = MAX(0, question_y - OLD_QUESTION_Y);
  if (reply->cut || prv_reply_height(page_at(middle), reply->text, y) <= reply->box.size.h) {
    reply->home = middle;
  }
}

// Decides every place where the screen can rest on a message.
static void prv_place_stops(Message* message, const Message* after, const ChatView* view) {
  const GRect box = message->box;
  if (!message->mine) {
    const int16_t bottom = box.origin.y + box.size.h - 1 - message->home - PAGE_TOP;
    // The hint and the band cover part of each page while you talk, so pages turn by half.
    message->step = view->listening ? PAGE_HEIGHT / 2 : PAGE_HEIGHT;
    message->last = MAX(0, bottom) / PAGE_HEIGHT * PAGE_HEIGHT;
    const int16_t room = view->port.origin.y + view->port.size.h - PAGE_TOP;
    if (view->listening && bottom - message->last > room) message->last += PAGE_HEIGHT / 2;
    return;
  }
  const int16_t hidden = NEW_QUESTION_Y + box.size.h - ROWS_BOTTOM;
  const bool tall = message->full_height > QUESTION_MAX_HEIGHT;
  message->home = MAX(0, box.origin.y - NEW_QUESTION_Y);
  message->step = TALL_QUESTION_STEP;
  message->last =
      (MAX(0, hidden) + TALL_QUESTION_STEP - 1) / TALL_QUESTION_STEP * TALL_QUESTION_STEP;
  // A short question shows above its reply, or at the end of the chat.
  if (!tall && !(after && after->mine)) message->last = -1;
}

static int16_t prv_end_home(const ChatLayout* layout, const Message* last, const ChatView* view) {
  const bool draft = view->new_message || view->listening;
  const int16_t y = draft ? layout->draft_box.origin.y : layout->end_y;
  if (last && !last->mine) {
    const int16_t page = last->home + last->last;
    // An error stays on the page of the reply only if all of its lines fit there.
    const bool fits = view->state != StateFailed || layout->bottom_y - GAP - page <= PAGE_BOTTOM;
    if (fits && y - page <= (view->dots ? DOTS_Y_MAX : END_Y_MAX)) return page;
  }
  // A question stays where its draft was, unless that leaves no room for the typing dots.
  if (view->receipt && !draft) {
    const int16_t start = last->box.origin.y - END_Y;
    if (layout->end_y + TYPING_HEIGHT + GAP <= start + PAGE_BOTTOM) return MAX(0, start);
  }
  return MAX(0, y - END_Y);
}
#endif

static int16_t prv_eyes_end(Page page, int16_t y) {
  return flow_row(page, y, EYES_HEIGHT, TEXT_INSET).origin.x + EYES_WIDTH + TIME_GAP;
}

// The page of everything after the last message.
static Page prv_end_page(const ChatLayout* layout, const ChatView* view) {
  return page_moving(layout->end_home, view->rest, view->top);
}

// The top and bottom of a circle are too narrow for the eyes and a draft next to each other, so
// these slide straight to where they will rest instead of following the edge.
static Page prv_draft_page(const ChatLayout* layout, const ChatView* view) {
  return page_still(layout->end_home, view->rest);
}

GPoint render_eyes_origin(const ChatLayout* layout, const ChatView* view) {
  const bool draft = view->new_message || view->listening;
  const Page page = draft ? prv_draft_page(layout, view) : prv_end_page(layout, view);
  return flow_row(page, layout->eyes_y, EYES_HEIGHT, TEXT_INSET).origin;
}

void render_layout(ChatLayout* layout, Message* messages, int count, const ChatView* view) {
  int16_t y = PBL_IF_ROUND_ELSE(PAGE_TOP, GAP) + (view->more ? LOADING_HEIGHT : 0);
  int latest = 0;
  time_t previous = 0;

  for (int i = 0; i < count; i++) {
    if (messages[i].mine) latest = i;
  }
  layout->latest_y = 0;
  layout->full_height = 0;
  for (int i = 0; i < count; i++) {
    Message* message = &messages[i];
    if (message->mine && i == latest) {
      layout->latest_y = y - GAP;
    }
    message->labelled = message->time >= previous + LABEL_AFTER_S;
    if (message->labelled) y += LABEL_HEIGHT;
    if (message->time) previous = message->time;
    message->box.origin.y = message->mine ? y : y - TEXT_LIFT;
    if (message->mine) {
      message->box.size.h = message->full_height + (message->reaction ? GAP + REACTION_HEIGHT : 0);
    } else {
      const bool may_cut = i < latest || view->collapsed;
#ifdef PBL_ROUND
      prv_place_reply(layout, message, i ? message - 1 : NULL, i < latest, may_cut);
#else
      message->cut = may_cut && !message->card && message->full_height > layout->longest_uncut;
      message->box.size.h = message->cut ? layout->cut_height : message->full_height;
#endif
    }
    y += message->box.size.h + GAP;
    layout->full_height += (message->mine ? message->box.size.h : message->full_height) + GAP;
  }

  if (view->receipt) {
    y += RECEIPT_HEIGHT;
  }
  // The very top of a round screen is too narrow for an error.
  if (!count) y = flow_place(page_at(0), y, 0);
  layout->end_y = y;

  const bool replied = count && !messages[count - 1].mine;
  const Page page = page_at(replied ? messages[count - 1].home : y - END_Y);

  if (view->dots) {
    y += TYPING_HEIGHT + GAP;
  } else if (view->state == StateFailed) {
    y += flow_text(NULL, page, view->error, render_font(false), y - TEXT_LIFT, 0,
                   GTextAlignmentRight) +
         GAP;
  }
  layout->new_shown = view->new_message;
  if (view->eyes) {
    // Two lines are higher than the eyes.
    if (view->away) y += GAP;
    y = flow_place(page, y, EYES_HEIGHT);
    layout->eyes_y = y;
  }
  if (view->new_message || view->listening) {
    const GSize size = prv_bubble_size(NEW_LABEL);
    layout->draft_box = prv_right(page, y, view->listening ? GSize(TYPING_WIDTH, size.h) : size);
    if (view->eyes && layout->draft_box.origin.x < prv_eyes_end(page, y)) {
      y += EYES_HEIGHT + GAP;
      layout->draft_box.origin.y = y;
    }
    y += size.h + GAP;
  } else if (view->eyes) {
    y += EYES_HEIGHT + (view->away ? 2 * GAP : GAP);
  }
  layout->bottom_y = y;
#ifdef PBL_ROUND
  for (int i = 0; i < count; i++) {
    prv_place_stops(&messages[i], i + 1 < count ? &messages[i + 1] : NULL, view);
  }
  layout->end_home = prv_end_home(layout, count ? &messages[count - 1] : NULL, view);
#else
  layout->end_home = y - view->size.h;
#endif
  layout->height = PBL_IF_ROUND_ELSE(y + view->size.h, MAX(y, layout->latest_y + view->size.h));
}

static void prv_draw_text(GContext* ctx, const char* text, GFont font, GRect box, GColor color,
                          GTextAlignment alignment) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, alignment, NULL);
}

static int16_t prv_reaction_y(const Message* message) {
  return message->box.origin.y + message->full_height + GAP;
}

static void prv_draw_question(GContext* ctx, Page page, const Message* message) {
  const GRect box = message->box;
  const GRect bubble = prv_right(page, box.origin.y, GSize(box.size.w, message->full_height));
  graphics_context_set_fill_color(ctx, theme_color());
  graphics_fill_rect(ctx, bubble, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomRight);
  prv_draw_text(ctx, message->text, render_font(false),
                GRect(bubble.origin.x + BUBBLE_PADDING, bubble.origin.y,
                      bubble.size.w - 2 * BUBBLE_PADDING, bubble.size.h),
                theme_ink(), GTextAlignmentLeft);
  // A reaction looks like a reply.
  if (message->reaction) {
    const int16_t y = prv_reaction_y(message);
    const GRect row = flow_row(page, y, REACTION_HEIGHT, TEXT_INSET);
    prv_draw_text(ctx, message->reaction, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                  GRect(row.origin.x, y - TEXT_LIFT, row.size.w, REACTION_HEIGHT + TEXT_LIFT),
                  GColorBlack, GTextAlignmentLeft);
  }
}

static void prv_draw_receipt(GContext* ctx, const ChatView* view, int16_t right, int16_t y) {
  static const char* const LABELS[] = {
      [ReceiptSending] = "Sending…", [ReceiptSent] = "Sent", [ReceiptRead] = "Read"};
  const int ticks = view->receipt == ReceiptSending ? 0 : view->receipt == ReceiptRead ? 2 : 1;

  graphics_context_set_stroke_color(ctx, SMALL_COLOR);
  graphics_context_set_stroke_width(ctx, 2);
  if (view->state == StatePolling) {
    const int32_t angle = TRIG_MAX_ANGLE * view->frame / FRAMES;
    graphics_draw_arc(ctx, GRect(right - 12, y + 5, 10, 10), GOvalScaleModeFitCircle, angle,
                      angle + 3 * TRIG_MAX_ANGLE / 4);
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
  prv_draw_text(ctx, LABELS[view->receipt], fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                GRect(0, y, right, RECEIPT_HEIGHT), SMALL_COLOR, GTextAlignmentRight);
}

static void prv_draw_dots(GContext* ctx, GRect box, int frame, GColor color) {
  graphics_context_set_fill_color(ctx, color);
  for (int i = 0; i < 3; i++) {
    const int32_t angle = TRIG_MAX_ANGLE * (2 * frame - 4 * i) / FRAMES;
    const int16_t lift = MAX(0, sin_lookup(angle)) * 5 / TRIG_MAX_RATIO;
    graphics_fill_circle(
        ctx, GPoint(box.origin.x + 14 + 13 * i, box.origin.y + box.size.h / 2 + 1 - lift), 3);
  }
}

static void prv_draw_typing(GContext* ctx, Page page, const ChatView* view, int16_t y) {
  const bool mine = view->state == StateTranscribing;
  const GRect row = flow_row(page, y, TYPING_HEIGHT, mine ? BUBBLE_INSET : TEXT_INSET);
  const GSize size = GSize(TYPING_WIDTH, TYPING_HEIGHT);
  const GRect box = mine ? prv_right(page, y, size) : (GRect){row.origin, size};

  graphics_context_set_fill_color(ctx, mine ? theme_color() : TYPING_COLOR);
  graphics_fill_rect(ctx, box, BUBBLE_RADIUS,
                     GCornersAll & ~(mine ? GCornerBottomRight : GCornerBottomLeft));
  if (view->emoji[0] && !mine) {
    const int16_t bounce =
        sin_lookup(TRIG_MAX_ANGLE * 2 * view->frame / FRAMES) * 2 / TRIG_MAX_RATIO;
    prv_draw_text(ctx, view->emoji, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                  GRect(box.origin.x, y + bounce, box.size.w, box.size.h), TYPING_INK,
                  GTextAlignmentCenter);
    return;
  }
  prv_draw_dots(ctx, box, view->frame, mine ? theme_ink() : TYPING_INK);
}

static const char* prv_time_format(void) { return clock_is_24h_style() ? "%H:%M" : "%l:%M %p"; }

static void prv_draw_label(GContext* ctx, time_t time, GRect box) {
  const time_t today = time_start_of_today();
  const char* day = time >= today                         ? ""
                    : time >= today - SECONDS_PER_DAY     ? "Yesterday "
                    : time >= today - 6 * SECONDS_PER_DAY ? "%a "
                                                          : "%e %b ";
  char format[24];
  char label[32];

  snprintf(format, sizeof(format), "%s%s", day, prv_time_format());
  strftime(label, sizeof(label), format, localtime(&time));
  prv_draw_text(ctx, label, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD), box, SMALL_COLOR,
                GTextAlignmentCenter);
}

static void prv_draw_time(GContext* ctx, Page page, time_t time, int16_t y) {
  char text[12];
  if (!time) return;
  strftime(text, sizeof(text), prv_time_format(), localtime(&time));
  prv_draw_text(ctx, text, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                GRect(prv_eyes_end(page, y), y, PBL_DISPLAY_WIDTH, EYES_HEIGHT), SMALL_COLOR,
                GTextAlignmentLeft);
}

static void prv_draw_away(GContext* ctx, Page page, int16_t y) {
  const GRect row = flow_row(page, y, EYES_HEIGHT, TEXT_INSET);
  const int16_t x = prv_eyes_end(page, y);
  prv_draw_text(ctx, "Can't reach\nyour phone", fonts_get_system_font(AWAY_FONT),
                GRect(x, y + EYES_HEIGHT / 2 - AWAY_LINE - TEXT_LIFT / 2,
                      row.origin.x + row.size.w - x, 3 * AWAY_LINE),
                ERROR_COLOR, GTextAlignmentLeft);
}

// Your next message is white until it is sent.
static void prv_draw_draft(GContext* ctx, Page page, const ChatView* view,
                           const ChatLayout* layout) {
  const GRect box = prv_right(page, layout->draft_box.origin.y, layout->draft_box.size);
  const GRect inside = grect_inset(box, GEdgeInsets(DRAFT_BORDER));
  const GCornerMask corners = GCornersAll & ~GCornerBottomRight;

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, box, BUBBLE_RADIUS, corners);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, inside, BUBBLE_RADIUS - DRAFT_BORDER, corners);
  if (view->listening) {
    // The dots stay still, because drawing them again and again could interrupt the recording.
    prv_draw_dots(ctx, box, DRAFT_FRAME, GColorBlack);
  } else {
    prv_draw_text(ctx, NEW_LABEL, render_font(false), box, GColorBlack, GTextAlignmentCenter);
  }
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

static void prv_draw_loading(GContext* ctx, Page page) {
  static const uint8_t PERCENT[] = {100, 90, 50};
  const int16_t top = PBL_IF_ROUND_ELSE(NEW_QUESTION_Y, GAP + LABEL_HEIGHT);
  const GRect bubble =
      prv_right(page, top, GSize(PBL_DISPLAY_WIDTH / 2 - MARGIN, EMPTY_BUBBLE_HEIGHT));

  graphics_context_set_fill_color(ctx, EMPTY_COLOR);
  graphics_fill_rect(ctx, bubble, BUBBLE_RADIUS, GCornersAll & ~GCornerBottomRight);
  for (int i = 0; i < (int)ARRAY_LENGTH(PERCENT); i++) {
    GRect line = flow_row(page, top + EMPTY_BUBBLE_HEIGHT + 2 * GAP + i * EMPTY_LINE_STEP,
                          EMPTY_LINE_HEIGHT, TEXT_INSET);
    line.size.w = line.size.w * PERCENT[i] / 100;
    graphics_fill_rect(ctx, line, EMPTY_LINE_HEIGHT / 2, GCornersAll);
  }
}

bool render_shown(Page page, const Message* message, bool selected) {
#ifdef PBL_ROUND
  const GRect box = message->box;
  const int16_t y = box.origin.y - page.rest;
  if (!message->mine) {
    const int16_t height = MIN(y + box.size.h, PAGE_BOTTOM) - MAX(y, PAGE_TOP);
    return selected || height >= MIN(box.size.h, REPLY_MIN_HEIGHT);
  }
  if (message->full_height > QUESTION_MAX_HEIGHT) return true;
  return y >= PAGE_TOP && y + box.size.h <= PAGE_BOTTOM &&
         box.size.w <=
             flow_row(page_at(page.rest), box.origin.y, message->full_height, BUBBLE_INSET).size.w;
#else
  return true;
#endif
}

void render_remember(Message* messages, int count, const ChatView* view) {
  const bool sliding = view->top != view->rest;
  for (int i = 0; i < count; i++) {
    Message* message = &messages[i];
    if (sliding && message->left != NOT_SHOWN) continue;
    const Page page = page_still(message->home, view->rest);
    const bool shown =
        message->box.origin.y != UNPLACED && render_shown(page, message, i == view->selected);
    message->left = shown ? view->rest - message->box.origin.y : NOT_SHOWN;
  }
}

static Page prv_message_page(const Message* message, const ChatView* view) {
  Page page = page_moving(message->home, view->rest, view->top);
  if (view->top != view->rest && message->left != NOT_SHOWN) {
    page.left = message->box.origin.y + message->left;
  }
  return page;
}

static bool prv_leaving(const Message* message, bool selected, const ChatView* view) {
  const Page page = prv_message_page(message, view);
  return page.left != page.rest && !render_shown(page, message, selected);
}

// How much of the leaving messages would still be on screen at the end of the slide.
static int16_t prv_remains(const Message* messages, int count, const ChatView* view) {
  const bool up = view->rest > view->top;
  int16_t most = 0;
  for (int i = 0; i < count; i++) {
    if (!prv_leaving(&messages[i], i == view->selected, view)) continue;
    const int16_t y = messages[i].box.origin.y - view->rest;
    most = MAX(most, up ? y + messages[i].box.size.h - PAGE_TOP : PAGE_BOTTOM - y);
  }
  return up ? -most : most;
}

// Finds where to draw a message now, if at all. One that leaves moves a little faster than the
// screen, so that nothing of it remains when the screen comes to rest.
static bool prv_place(Message* message, Page* page, bool selected, const ChatView* view,
                      int16_t remains) {
  *page = prv_message_page(message, view);
  if (prv_leaving(message, selected, view)) {
    const int32_t distance = abs(page->rest - page->left);
    const int32_t done = MIN(abs(view->top - page->left), distance);
    const int16_t shift = remains * done / distance;
    message->box.origin.y += shift;
    *page = page_moving(page->home + shift, page->left + shift, page->top);
    return true;
  }
  return render_shown(*page, message, selected);
}

void render_chat(GContext* ctx, const ChatLayout* layout, const Message* messages, int count,
                 const ChatView* view) {
  const GSize size = view->size;
  const int16_t top = view->top;

  if (view->more) {
    const char* hint = view->history_failed ? "Up to retry history" : "Up for older messages";
    prv_draw_text(ctx, view->loading ? "Loading…" : hint,
                  fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                  GRect(0, PBL_IF_ROUND_ELSE(PAGE_TOP, GAP / 2), size.w, LOADING_HEIGHT),
                  SMALL_COLOR, GTextAlignmentCenter);
  }
  if (view->needs_setup && !count) {
    prv_draw_setup(ctx, size, view->picture);
    return;
  }
  if (!view->loaded && !count && !view->away && view->state == StateIdle) {
    prv_draw_loading(ctx, page_still(0, view->rest));
  }
  const int selected = view->selected;
  const int16_t remains = prv_remains(messages, count, view);
  // Not on the stack, which is small.
  static Message placed;
  for (int i = 0; i < count; i++) {
    placed = messages[i];
    const Message* message = &placed;
    GRect box = message->box;
    Page page;
    if (box.origin.y + box.size.h < top || box.origin.y - LABEL_HEIGHT > top + size.h) {
      continue;
    }
    const bool shown = prv_place(&placed, &page, i == selected, view, remains);
    box = message->box;
    if (message->labelled) {
      const int16_t y = box.origin.y + (message->mine ? 0 : TEXT_LIFT) - LABEL_HEIGHT;
      prv_draw_label(ctx, message->time, GRect(0, y, size.w, LABEL_HEIGHT));
    }
    if (!shown) continue;
    if (message->mine) {
      prv_draw_question(ctx, page, message);
    } else if (message->card) {
      card_draw(ctx, page, message->text, render_font(true), box.origin.y,
                i == selected ? view->choice : -1, NULL);
    } else {
      graphics_context_set_text_color(ctx, GColorBlack);
      flow_text(ctx, page, message->text, render_font(true), box.origin.y,
                PBL_IF_ROUND_ELSE(true, message->cut) ? box.size.h : 0, GTextAlignmentLeft);
    }
    profile_once(FirstChat);
    profile_drawn(message->number);
  }
  const Page end = prv_end_page(layout, view);
  if (view->state == StateFailed && flow_shown(end, layout->end_y, TYPING_HEIGHT)) {
    graphics_context_set_text_color(ctx, ERROR_COLOR);
    flow_text(ctx, end, view->error, render_font(false), layout->end_y - TEXT_LIFT, 0,
              GTextAlignmentRight);
  }
  flow_mask(ctx, top);
  for (int i = 0; i < count; i++) {
    placed = messages[i];
    Page page;
    if (placed.mine && !placed.reaction) continue;
    if (!prv_place(&placed, &page, i == selected, view, remains)) continue;
    if (placed.mine) {
      flow_bar(ctx, end, prv_reaction_y(&placed), REACTION_HEIGHT, BAR_COLOR);
      continue;
    }
    flow_bar(ctx, end, placed.box.origin.y + TEXT_LIFT, placed.box.size.h,
             i == selected ? GColorBlack : BAR_COLOR);
  }

  if (view->new_message || view->listening) {
    prv_draw_draft(ctx, prv_draft_page(layout, view), view, layout);
  } else if (view->eyes && view->away) {
    prv_draw_away(ctx, end, layout->eyes_y);
  } else if (view->eyes) {
    prv_draw_time(ctx, end, messages[count - 1].time, layout->eyes_y);
  }
  if (view->receipt) {
    const int16_t y = layout->end_y - RECEIPT_HEIGHT - GAP;
    const GRect row = flow_row(end, y, RECEIPT_HEIGHT, TEXT_INSET);
    prv_draw_receipt(ctx, view, row.origin.x + row.size.w, y);
  }
  if (view->dots) {
    prv_draw_typing(ctx, end, view, layout->end_y);
  }
}

void render_button(Layer* layer, GContext* ctx) {
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_circle(ctx, GPoint(BUTTON_RADIUS, BUTTON_RADIUS), BUTTON_RADIUS);
}
