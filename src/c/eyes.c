#include "eyes.h"

#include "util.h"

#define EYE_RADIUS 10
#define EYE_SPACING 24
#define PUPIL_RADIUS 5
#define LID_RADIUS 12

typedef struct {
  uint16_t ms;
  bool shut;
  GPoint look;
} Pose;

typedef struct {
  const Pose* poses;
  int count;
} Mood;

static const Pose CALM[] = {
    {.ms = 4000},
    {.ms = 150, .shut = true},
};

// Looks at your next message.
static const Pose ASIDE[] = {
    {.ms = 4000, .look = {4, 0}},
    {.ms = 150, .shut = true},
};

// The phone is gone.
static const Pose SHUT[] = {
    {.ms = 60000, .shut = true},
};

// A mood repeats its poses. chat.c decides which mood to show.
static const Mood MOODS[] = {
    [EyesCalm] = {CALM, ARRAY_LENGTH(CALM)},
    [EyesAside] = {ASIDE, ARRAY_LENGTH(ASIDE)},
    [EyesShut] = {SHUT, ARRAY_LENGTH(SHUT)},
};

static Layer* s_layer;
static AppTimer* s_timer;
static EyesMood s_mood;
static int s_pose;

static void prv_next(void* context) {
  const Mood* mood = &MOODS[s_mood];
  s_pose = (s_pose + 1) % mood->count;
  s_timer = app_timer_register(mood->poses[s_pose].ms, prv_next, NULL);
  layer_mark_dirty(s_layer);
}

static void prv_draw_eye(GContext* ctx, GPoint eye, const Pose* pose) {
  if (pose->shut) {
    const GRect lid = GRect(eye.x - LID_RADIUS, eye.y - 2 * LID_RADIUS + 4, 2 * LID_RADIUS + 1,
                            2 * LID_RADIUS + 1);
    graphics_draw_arc(ctx, lid, GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE(130),
                      DEG_TO_TRIGANGLE(230));
    return;
  }
  const GPoint pupil = GPoint(eye.x + pose->look.x, eye.y + pose->look.y);
  graphics_draw_circle(ctx, eye, EYE_RADIUS);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_circle(ctx, pupil, PUPIL_RADIUS);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_circle(ctx, GPoint(pupil.x - 2, pupil.y - 2), 1);
}

static void prv_draw(Layer* layer, GContext* ctx) {
  const Pose* pose = &MOODS[s_mood].poses[s_pose];
  const GPoint left = GPoint(EYES_HEIGHT / 2, EYES_HEIGHT / 2);

  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  prv_draw_eye(ctx, left, pose);
  prv_draw_eye(ctx, GPoint(left.x + EYE_SPACING, left.y), pose);
}

void eyes_set(EyesMood mood, GPoint origin) {
  const GRect frame = GRect(origin.x - 1, origin.y, EYES_WIDTH, EYES_HEIGHT);
  const GRect old = layer_get_frame(s_layer);
  if (!grect_equal(&frame, &old)) layer_set_frame(s_layer, frame);
  if (mood == s_mood) return;
  cancel_timer(&s_timer);
  s_mood = mood;
  s_pose = 0;
  layer_set_hidden(s_layer, mood == EyesHidden);
  layer_mark_dirty(s_layer);
  if (mood != EyesHidden) s_timer = app_timer_register(MOODS[mood].poses[0].ms, prv_next, NULL);
}

void eyes_load(Layer* parent) {
  s_layer = layer_create(GRectZero);
  layer_set_hidden(s_layer, true);
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(parent, s_layer);
}

void eyes_unload(void) {
  cancel_timer(&s_timer);
  layer_destroy(s_layer);
}
