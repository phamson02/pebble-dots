#include "scroll.h"

#include "util.h"

#define TAP_DISTANCE 10
#define SWIPE_DISTANCE 30

static Scroll* s_touching;

GSize scroll_view(const Scroll* scroll) {
  return layer_get_frame(scroll_layer_get_layer(scroll->layer)).size;
}

#ifdef PBL_ROUND
static int16_t prv_height(const Scroll* scroll) { return scroll->height; }

int16_t scroll_top(const Scroll* scroll) { return -layer_get_bounds(scroll->pages).origin.y; }

int16_t scroll_rest(const Scroll* scroll) { return scroll->target; }

static void prv_stopped(Animation* animation, bool finished, void* context) {
  Scroll* scroll = context;
  if (property_animation_get_animation(scroll->animation) == animation) scroll->animation = NULL;
}

// An animation that never drew a frame doesn't call prv_stopped, so this can't wait for it.
static void prv_stop(Scroll* scroll) {
  PropertyAnimation* animation = scroll->animation;
  scroll->animation = NULL;
  if (animation) animation_unschedule(property_animation_get_animation(animation));
}

static void prv_move(Scroll* scroll, int16_t y, bool animated) {
  prv_stop(scroll);
  GPoint to = GPoint(0, -y);
  if (animated) {
    scroll->animation = property_animation_create_bounds_origin(scroll->pages, NULL, &to);
  }
  if (!scroll->animation) {
    GRect bounds = layer_get_bounds(scroll->pages);
    bounds.origin = to;
    layer_set_bounds(scroll->pages, bounds);
    return;
  }
  Animation* animation = property_animation_get_animation(scroll->animation);
  animation_set_handlers(animation, (AnimationHandlers){.stopped = prv_stopped}, scroll);
  animation_schedule(animation);
}
#else
static int16_t prv_height(const Scroll* scroll) {
  return scroll_layer_get_content_size(scroll->layer).h;
}

// What is on screen now, even halfway through an animation.
int16_t scroll_top(const Scroll* scroll) {
  return -scroll_layer_get_content_offset(scroll->layer).y;
}

// Where the screen rests, or is about to.
int16_t scroll_rest(const Scroll* scroll) {
  return scroll->loose ? scroll_top(scroll) : scroll->target;
}

static void prv_move(Scroll* scroll, int16_t y, bool animated) {
  scroll_layer_set_content_offset(scroll->layer, GPoint(0, -y), animated);
}

static void prv_moved(ScrollLayer* layer, void* context) {
  Scroll* scroll = context;
  if (scroll->held) scroll->loose = true;
  if (scroll->handlers.moved) scroll->handlers.moved();
}
#endif

static int16_t prv_clamp(const Scroll* scroll, int16_t y) {
  return clamp(y, 0, MAX(0, prv_height(scroll) - scroll_view(scroll).h));
}

void scroll_to(Scroll* scroll, int16_t y, bool animated) {
  y = prv_clamp(scroll, y);
  if (y == scroll_rest(scroll) && (animated || y == scroll_top(scroll))) return;
  scroll->target = y;
  prv_move(scroll, y, animated);
#ifndef PBL_ROUND
  scroll->loose = false;
#endif
}

// Keeps the screen still when content above it grows or shrinks.
void scroll_shift(Scroll* scroll, int16_t distance) {
  const int16_t top = scroll_top(scroll);
  const int16_t rest = scroll_rest(scroll);
  const int16_t target = prv_clamp(scroll, rest + distance);
  if (!distance && target == rest) return;
  scroll->target = target;
  prv_move(scroll, prv_clamp(scroll, top + distance), false);
  if (top != rest) prv_move(scroll, target, true);
}

static void prv_touch(const TouchEvent* event, void* context) {
  Scroll* scroll = context;
  const GPoint point = GPoint(event->x, event->y);
  const int x = point.x - scroll->touched.x;
  const int y = point.y - scroll->touched.y;
  if (event->type == TouchEvent_Touchdown) {
    scroll->touched = point;
    scroll->held = true;
#ifdef PBL_ROUND
  } else if (scroll->held && abs(y) > SWIPE_DISTANCE && abs(y) > abs(x)) {
    // Turns at once, and only once until the finger lifts.
    scroll->held = false;
    scroll->handlers.turned(y < 0 ? 1 : -1);
#else
  } else if (scroll->held && scroll_top(scroll) != scroll->target) {
    // The finger stopped an animation.
    scroll->loose = true;
#endif
  }
  if (event->type != TouchEvent_Liftoff) return;
  const bool tapped = scroll->held && abs(x) <= TAP_DISTANCE && abs(y) <= TAP_DISTANCE;
  scroll->held = false;
  if (tapped && scroll->handlers.tapped) scroll->handlers.tapped(point);
}

void scroll_appear(Scroll* scroll) {
  s_touching = scroll;
  touch_service_subscribe(prv_touch, scroll);
}

void scroll_disappear(Scroll* scroll) {
  scroll->held = false;
  if (s_touching != scroll) return;
  s_touching = NULL;
  touch_service_unsubscribe();
}

void scroll_set_content(Scroll* scroll, Layer* content) {
#ifdef PBL_ROUND
  layer_add_child(scroll->pages, content);
#else
  scroll_layer_add_child(scroll->layer, content);
#endif
}

void scroll_resize(Scroll* scroll, int16_t height) {
#ifdef PBL_ROUND
  scroll->height = height;
#else
  scroll_layer_set_content_size(scroll->layer, GSize(scroll_view(scroll).w, height));
#endif
}

void scroll_set_frame(Scroll* scroll, GRect frame) { scroll_layer_set_frame(scroll->layer, frame); }

void scroll_load(Scroll* scroll, Window* window, Layer* parent, ScrollHandlers handlers) {
  const GSize size = layer_get_bounds(window_get_root_layer(window)).size;
  *scroll = (Scroll){.handlers = handlers};
  scroll->layer = scroll_layer_create(GRect(0, 0, size.w, size.h));
  scroll_layer_set_shadow_hidden(scroll->layer, true);
  scroll_layer_set_context(scroll->layer, scroll);
  scroll_layer_set_callbacks(scroll->layer, (ScrollLayerCallbacks){
                                                .click_config_provider = handlers.click_config,
#ifndef PBL_ROUND
                                                .content_offset_changed_handler = prv_moved,
#endif
                                            });
  scroll_layer_set_click_config_onto_window(scroll->layer, window);
  layer_add_child(parent, scroll_layer_get_layer(scroll->layer));
#ifdef PBL_ROUND
  scroll->pages = layer_create(GRect(0, 0, size.w, size.h));
  scroll_layer_add_child(scroll->layer, scroll->pages);
#endif
}

void scroll_unload(Scroll* scroll) {
#ifdef PBL_ROUND
  prv_stop(scroll);
  layer_destroy(scroll->pages);
#endif
  scroll_layer_destroy(scroll->layer);
}
