// Stands in for the watch, so that the real code in src/c runs on a computer. main.c starts as it
// does on a watch. Its event loop is here, and obeys watch.js: it reads one command from each line
// of the input, prints what the watch did, and ends with a line that has only a dot.
//
// It leaves out the look of menus, animations and the shape of a round screen. Text is measured
// only roughly, so don't test exact positions.
#include <malloc.h>
#include <pebble.h>

#define START_TIME 1700000000
#define TIME_LIMIT_S 30
#define TALK_MS 20
#define TALK_SAMPLES 320
#define DRAIN_MS 500

// These do nothing, and return 0, false, NULL or an empty rectangle.
#define NOTHING(name)                      \
  int64_t nothing_##name(void) asm(#name); \
  int64_t nothing_##name(void) { return 0; }

NOTHING(action_menu_get_root_level)
NOTHING(action_menu_hierarchy_destroy)
NOTHING(action_menu_open)
NOTHING(action_menu_set_result_window)
NOTHING(animation_schedule)
NOTHING(animation_set_handlers)
NOTHING(animation_unschedule)
NOTHING(animation_unschedule_all)
NOTHING(app_comm_set_sniff_interval)
NOTHING(app_glance_add_slice)
NOTHING(app_touch_navigation_enable)
NOTHING(atan2_lookup)
NOTHING(gbitmap_create_with_resource)
NOTHING(gbitmap_destroy)
NOTHING(gbitmap_get_bounds)
NOTHING(graphics_context_set_compositing_mode)
NOTHING(graphics_context_set_fill_color)
NOTHING(graphics_context_set_stroke_color)
NOTHING(graphics_context_set_stroke_width)
NOTHING(graphics_context_set_text_color)
NOTHING(graphics_draw_arc)
NOTHING(graphics_draw_bitmap_in_rect)
NOTHING(graphics_draw_circle)
NOTHING(graphics_draw_line)
NOTHING(graphics_draw_round_rect)
NOTHING(graphics_fill_circle)
NOTHING(graphics_fill_radial)
NOTHING(graphics_fill_rect)
NOTHING(graphics_text_attributes_create)
NOTHING(graphics_text_attributes_destroy)
NOTHING(graphics_text_attributes_enable_paging)
NOTHING(graphics_text_attributes_enable_screen_text_flow)
NOTHING(layer_get_mic_accessory_bounds)
NOTHING(layer_mark_dirty)
NOTHING(light_enable_interaction)
NOTHING(menu_cell_basic_draw)
NOTHING(menu_layer_create)
NOTHING(menu_layer_destroy)
NOTHING(menu_layer_get_layer)
NOTHING(menu_layer_set_callbacks)
NOTHING(menu_layer_set_click_config_onto_window)
NOTHING(menu_layer_set_highlight_colors)
NOTHING(menu_layer_set_selected_index)
NOTHING(mic_stream_to_phone_start)
NOTHING(mic_stream_to_phone_stop)
NOTHING(persist_exists)
NOTHING(persist_read_int)
NOTHING(persist_write_bool)
NOTHING(persist_write_int)
NOTHING(property_animation_create_bounds_origin)
NOTHING(property_animation_get_animation)
NOTHING(quiet_time_is_active)
NOTHING(scroll_layer_set_shadow_hidden)
NOTHING(sin_lookup)
NOTHING(speaker_set_volume)
NOTHING(time_start_of_today)
NOTHING(unobstructed_area_service_subscribe)
NOTHING(unobstructed_area_service_unsubscribe)

// The only one saved is whether Dots was connected. It was, so it starts by listening.
bool persist_read_bool(const uint32_t key) { return true; }

void app_glance_reload(AppGlanceReloadCallback callback, void* context) { dprintf(1, "glance\n"); }

bool clock_is_24h_style(void) { return true; }

// Memory. The linker sends malloc and free here.

static size_t s_free = 100000;

void* __real_malloc(size_t size);
void __real_free(void* data);

void* __wrap_malloc(size_t size) {
  if (size > s_free) return NULL;
  s_free -= size;
  return __real_malloc(size);
}

void __wrap_free(void* data) {
  s_free += malloc_usable_size(data);
  __real_free(data);
}

size_t heap_bytes_free(void) { return s_free; }

static void* prv_new(size_t size) { return memset(malloc(size), 0, size); }

// Timers and the clock, which moves only when a test says so.

struct AppTimer {
  AppTimer* next;
  uint32_t due;
  AppTimerCallback callback;
  void* data;
};

static AppTimer* s_timers;
static uint32_t s_now;

static bool s_connected;
static ConnectionHandler s_connection_changed;

bool connection_service_peek_pebble_app_connection(void) { return s_connected; }

void connection_service_subscribe(ConnectionHandlers handlers) {
  s_connection_changed = handlers.pebble_app_connection_handler;
  s_connected = atoi(getenv("CONNECTED"));
}

void connection_service_unsubscribe(void) { s_connection_changed = NULL; }

// PebbleOS ignores a vibration while another one goes on.
static uint32_t s_vibe_end;

static void prv_vibrate(const char* name, uint32_t ms) {
  if (s_now < s_vibe_end) return;
  s_vibe_end = s_now + ms;
  dprintf(1, "%s\n", name);
}

void vibes_short_pulse(void) { prv_vibrate("buzz", 250); }
void vibes_long_pulse(void) { prv_vibrate("alarm", 500); }
void vibes_cancel(void) { s_vibe_end = s_now; }

time_t time(time_t* result) { return START_TIME + s_now / 1000; }

AppTimer* app_timer_register(uint32_t ms, AppTimerCallback callback, void* data) {
  AppTimer** place = &s_timers;
  while (*place && (*place)->due <= s_now + ms) place = &(*place)->next;
  AppTimer* timer = prv_new(sizeof(AppTimer));
  *timer = (AppTimer){*place, s_now + ms, callback, data};
  return *place = timer;
}

void app_timer_cancel(AppTimer* timer) {
  AppTimer** place = &s_timers;
  while (*place && *place != timer) place = &(*place)->next;
  if (!*place) return;
  *place = timer->next;
  free(timer);
}

static void prv_drain(void);

static void prv_wait(uint32_t ms) {
  const uint32_t end = s_now + ms;
  while (s_timers && s_timers->due <= end) {
    const AppTimer timer = *s_timers;
    s_now = timer.due;
    app_timer_cancel(s_timers);
    timer.callback(timer.data);
  }
  s_now = end;
  prv_drain();
}

// Messages. One is on its way to the phone at a time, until the phone has it.

struct Dictionary {
  uint8_t count;
  uint8_t tuples[];
};

static AppMessageInboxReceived s_received;
static AppMessageOutboxSent s_sent;
static AppMessageOutboxFailed s_failed;
static DictionaryIterator s_outbox;
static uint32_t s_inbox_size;
static bool s_sending;

static void prv_print_hex(const void* data, size_t length) {
  for (size_t i = 0; i < length; i++) dprintf(1, "%02x", ((const uint8_t*)data)[i]);
  dprintf(1, "\n");
}

static Tuple* prv_next(Tuple* tuple) { return (Tuple*)(tuple->value->data + tuple->length); }

Tuple* dict_find(const DictionaryIterator* iter, const uint32_t key) {
  Tuple* tuple = (Tuple*)iter->dictionary->tuples;
  for (int i = 0; i < iter->dictionary->count; i++, tuple = prv_next(tuple)) {
    if (tuple->key == key) return tuple;
  }
  return NULL;
}

static DictionaryResult prv_write(DictionaryIterator* iter, uint32_t key, TupleType type,
                                  const void* data, uint16_t length) {
  iter->cursor->key = key;
  iter->cursor->type = type;
  iter->cursor->length = length;
  memcpy(iter->cursor->value->data, data, length);
  iter->cursor = prv_next(iter->cursor);
  iter->dictionary->count++;
  return DICT_OK;
}

DictionaryResult dict_write_data(DictionaryIterator* iter, const uint32_t key,
                                 const uint8_t* const data, const uint16_t length) {
  return prv_write(iter, key, TUPLE_BYTE_ARRAY, data, length);
}

DictionaryResult dict_write_cstring(DictionaryIterator* iter, const uint32_t key,
                                    const char* const text) {
  return prv_write(iter, key, TUPLE_CSTRING, text, strlen(text) + 1);
}

DictionaryResult dict_write_int32(DictionaryIterator* iter, const uint32_t key,
                                  const int32_t value) {
  return prv_write(iter, key, TUPLE_INT, &value, sizeof(value));
}

DictionaryResult dict_write_uint8(DictionaryIterator* iter, const uint32_t key,
                                  const uint8_t value) {
  return prv_write(iter, key, TUPLE_UINT, &value, sizeof(value));
}

AppMessageInboxReceived app_message_register_inbox_received(AppMessageInboxReceived received) {
  s_received = received;
  return NULL;
}

AppMessageOutboxSent app_message_register_outbox_sent(AppMessageOutboxSent sent) {
  s_sent = sent;
  return NULL;
}

AppMessageOutboxFailed app_message_register_outbox_failed(AppMessageOutboxFailed failed) {
  s_failed = failed;
  return NULL;
}

AppMessageResult app_message_open(const uint32_t inbox_size, const uint32_t outbox_size) {
  s_inbox_size = inbox_size;
  s_outbox.dictionary = prv_new(outbox_size);
  return APP_MSG_OK;
}

AppMessageResult app_message_outbox_begin(DictionaryIterator** iter) {
  if (s_sending) return APP_MSG_BUSY;
  s_outbox.dictionary->count = 0;
  s_outbox.cursor = (Tuple*)s_outbox.dictionary->tuples;
  *iter = &s_outbox;
  return APP_MSG_OK;
}

AppMessageResult app_message_outbox_send(void) {
  s_sending = true;
  dprintf(1, "packet ");
  prv_print_hex(s_outbox.dictionary, (uint8_t*)s_outbox.cursor - (uint8_t*)s_outbox.dictionary);
  return APP_MSG_OK;
}

static void prv_receive(const char* hex) {
  const size_t length = strcspn(hex, "\n") / 2;
  if (length > s_inbox_size) abort();
  // Each message has its own memory, so reading past its end or keeping a part of it is an error.
  uint8_t* data = __real_malloc(length);
  for (size_t i = 0; i < length; i++) sscanf(hex + 2 * i, "%2hhx", &data[i]);
  s_received(&(DictionaryIterator){.dictionary = (Dictionary*)data}, NULL);
  __real_free(data);
}

// The microphone.

static MicCaptureHandlers s_mic;
static bool s_recording;

MicCaptureStartResult mic_capture_start(MicCaptureHandlers handlers, void* context) {
  s_mic = handlers;
  s_recording = true;
  return MicCaptureStartOk;
}

void mic_capture_stop(void) { s_recording = false; }

bool mic_capture_is_active(void) { return s_recording; }

static void prv_talk(int ms) {
  static const int16_t samples[TALK_SAMPLES];
  for (; ms > 0; ms -= TALK_MS) {
    prv_wait(TALK_MS);
    if (s_recording) s_mic.data(samples, TALK_SAMPLES, NULL);
  }
}

// The speaker. It prints how many bytes it played.

static SpeakerStatus s_speaker;
static uint32_t s_played;
static uint32_t s_drained;

SpeakerStatus speaker_get_status(void) { return s_speaker; }

bool speaker_stream_open(SpeakerPcmFormat format, uint8_t volume) {
  s_speaker = SpeakerStatusPlaying;
  s_played = 0;
  return true;
}

uint32_t speaker_stream_write(const void* data, uint32_t length) {
  s_played += length;
  return length;
}

void speaker_stop(void) {
  if (s_speaker) dprintf(1, "played %d\n", (int)s_played);
  s_speaker = SpeakerStatusIdle;
}

// What the speaker already has still plays after this.
void speaker_stream_close(void) {
  s_speaker = SpeakerStatusDraining;
  s_drained = s_now + DRAIN_MS;
}

static void prv_drain(void) {
  if (s_speaker == SpeakerStatusDraining && s_now >= s_drained) speaker_stop();
}

// Text. Each letter is half as wide as its font is high, and lines break only at spaces.

GFont fonts_get_system_font(const char* key) { return (GFont)key; }

PreferredContentSize preferred_content_size(void) { return atoi(getenv("TEXT_SIZE")); }

// Lines that don't fit in the box are left out, except the first. The rest starts at the result.
static const char* prv_fit(const char* text, GFont const font, const GRect box, GSize* size) {
  const int height = atoi(strstr((const char*)font, "GOTHIC_") + strlen("GOTHIC_"));
  int width = 0;
  int widest = 0;
  int lines = 1;
  while (*text) {
    const int length = 1 + strcspn(text + 1, " \n");
    const int word = length * height / 2;
    if (*text == '\n' || (width && width + word > box.size.w)) {
      if ((lines + 1) * height > box.size.h) break;
      lines++;
      width = 0;
    }
    width += word;
    if (width > widest) widest = width;
    text += length;
  }
  *size = GSize(widest < box.size.w ? widest : box.size.w,
                lines * height < box.size.h ? lines * height : box.size.h);
  return text;
}

GSize graphics_text_layout_get_content_size(const char* text, GFont const font, const GRect box,
                                            const GTextOverflowMode overflow,
                                            const GTextAlignment alignment) {
  GSize size;
  prv_fit(text, font, box, &size);
  return size;
}

GSize graphics_text_layout_get_content_size_with_attributes(const char* text, GFont const font,
                                                            const GRect box,
                                                            const GTextOverflowMode overflow,
                                                            const GTextAlignment alignment,
                                                            GTextAttributes* attributes) {
  return graphics_text_layout_get_content_size(text, font, box, overflow, alignment);
}

// Layers.

struct Layer {
  Layer* parent;
  Layer* child;
  Layer* next;
  GRect frame;
  GRect bounds;
  LayerUpdateProc draw;
  bool hidden;
};

struct GContext {
  GPoint origin;
  int16_t top;
  int16_t bottom;
};

struct ScrollLayer {
  Layer layer;
  // Its bounds move, and its size is that of everything there is to scroll.
  Layer content;
  ScrollLayerCallbacks callbacks;
  void* context;
};

bool grect_equal(const GRect* const a, const GRect* const b) { return !memcmp(a, b, sizeof(*a)); }

GRect grect_inset(GRect rect, GEdgeInsets by) {
  return GRect(rect.origin.x + by.left, rect.origin.y + by.top, rect.size.w - by.left - by.right,
               rect.size.h - by.top - by.bottom);
}

void layer_set_frame(Layer* layer, GRect frame) {
  layer->frame = frame;
  layer->bounds.size = frame.size;
}

Layer* layer_create(GRect frame) {
  Layer* layer = prv_new(sizeof(Layer));
  layer_set_frame(layer, frame);
  return layer;
}

void layer_add_child(Layer* parent, Layer* child) {
  Layer** place = &parent->child;
  while (*place) place = &(*place)->next;
  *place = child;
  child->parent = parent;
}

static void prv_remove_from_parent(Layer* layer) {
  if (!layer->parent) return;
  Layer** place = &layer->parent->child;
  while (*place != layer) place = &(*place)->next;
  *place = layer->next;
}

void layer_destroy(Layer* layer) {
  for (Layer* child = layer->child; child; child = child->next) child->parent = NULL;
  prv_remove_from_parent(layer);
  free(layer);
}

GRect layer_get_frame(const Layer* layer) { return layer->frame; }

GRect layer_get_bounds(const Layer* layer) { return layer->bounds; }

GRect layer_get_unobstructed_bounds(const Layer* layer) { return layer->bounds; }

void layer_set_bounds(Layer* layer, GRect bounds) { layer->bounds = bounds; }

void layer_set_hidden(Layer* layer, bool hidden) { layer->hidden = hidden; }

void layer_set_update_proc(Layer* layer, LayerUpdateProc draw) { layer->draw = draw; }

ScrollLayer* scroll_layer_create(GRect frame) {
  ScrollLayer* scroll = prv_new(sizeof(ScrollLayer));
  layer_set_frame(&scroll->layer, frame);
  layer_set_frame(&scroll->content, scroll->layer.bounds);
  layer_add_child(&scroll->layer, &scroll->content);
  return scroll;
}

void scroll_layer_destroy(ScrollLayer* scroll) {
  prv_remove_from_parent(&scroll->layer);
  free(scroll);
}

Layer* scroll_layer_get_layer(const ScrollLayer* scroll) { return (Layer*)&scroll->layer; }

void scroll_layer_add_child(ScrollLayer* scroll, Layer* child) {
  layer_add_child(&scroll->content, child);
}

void scroll_layer_set_frame(ScrollLayer* scroll, GRect frame) {
  layer_set_frame(&scroll->layer, frame);
}

GSize scroll_layer_get_content_size(const ScrollLayer* scroll) {
  return scroll->content.bounds.size;
}

void scroll_layer_set_content_size(ScrollLayer* scroll, GSize size) {
  scroll->content.bounds.size = size;
}

GPoint scroll_layer_get_content_offset(ScrollLayer* scroll) {
  return scroll->content.bounds.origin;
}

void scroll_layer_set_content_offset(ScrollLayer* scroll, GPoint offset, bool animated) {
  scroll->content.bounds.origin = offset;
  ScrollLayerCallback moved = scroll->callbacks.content_offset_changed_handler;
  if (moved) moved(scroll, scroll->context);
}

void scroll_layer_set_callbacks(ScrollLayer* scroll, ScrollLayerCallbacks callbacks) {
  scroll->callbacks = callbacks;
}

void scroll_layer_set_context(ScrollLayer* scroll, void* context) { scroll->context = context; }

// Drawing prints each text on the screen, with its alignment and the left and top of its box.
void graphics_draw_text(GContext* ctx, const char* text, GFont const font, const GRect box,
                        const GTextOverflowMode overflow, const GTextAlignment alignment,
                        GTextAttributes* attributes) {
  const int16_t y = ctx->origin.y + box.origin.y;
  GSize size;
  const char* rest = prv_fit(text, font, box, &size);
  if (y >= ctx->bottom || y + size.h <= ctx->top) return;
  dprintf(1, "text %d %d %d ", alignment, ctx->origin.x + box.origin.x, y);
  prv_print_hex(text, rest - text);
}

static void prv_draw(Layer* layer, GContext ctx) {
  if (layer->hidden) return;
  ctx.origin.x += layer->frame.origin.x;
  ctx.origin.y += layer->frame.origin.y;
  const int16_t bottom = ctx.origin.y + layer->frame.size.h;
  if (ctx.origin.y > ctx.top) ctx.top = ctx.origin.y;
  if (bottom < ctx.bottom) ctx.bottom = bottom;
  ctx.origin.x += layer->bounds.origin.x;
  ctx.origin.y += layer->bounds.origin.y;
  if (layer->draw) layer->draw(layer, &ctx);
  for (Layer* child = layer->child; child; child = child->next) prv_draw(child, ctx);
}

// Windows and buttons.

struct Window {
  Window* below;
  Layer root;
  WindowHandlers handlers;
  ScrollLayer* scroll;
  ClickHandler click[NUM_BUTTONS];
  ClickHandler hold[NUM_BUTTONS];
};

static Window* s_window;

Window* window_create(void) {
  Window* window = prv_new(sizeof(Window));
  layer_set_frame(&window->root, GRect(0, 0, PBL_DISPLAY_WIDTH, PBL_DISPLAY_HEIGHT));
  return window;
}

void window_set_window_handlers(Window* window, WindowHandlers handlers) {
  window->handlers = handlers;
}

Layer* window_get_root_layer(const Window* window) { return (Layer*)&window->root; }

void window_stack_push(Window* window, bool animated) {
  if (s_window && s_window->handlers.disappear) s_window->handlers.disappear(s_window);
  window->below = s_window;
  s_window = window;
  window->handlers.load(window);
  if (window->handlers.appear) window->handlers.appear(window);
}

Window* window_stack_pop(bool animated) {
  Window* window = s_window;
  s_window = window->below;
  if (window->handlers.disappear) window->handlers.disappear(window);
  window->handlers.unload(window);
  if (s_window && s_window->handlers.appear) s_window->handlers.appear(s_window);
  return window;
}

// Only the window on top is ever removed.
bool window_stack_remove(Window* window, bool animated) {
  if (window != s_window) return false;
  window_stack_pop(animated);
  return true;
}

void window_destroy(Window* window) {
  if (window == s_window) window_stack_pop(false);
  free(window);
}

void scroll_layer_set_click_config_onto_window(ScrollLayer* scroll, Window* window) {
  window->scroll = scroll;
}

void window_single_click_subscribe(ButtonId button, ClickHandler handler) {
  s_window->click[button] = handler;
}

void window_single_repeating_click_subscribe(ButtonId button, uint16_t ms, ClickHandler handler) {
  s_window->click[button] = handler;
}

void window_long_click_subscribe(ButtonId button, uint16_t ms, ClickHandler down, ClickHandler up) {
  s_window->hold[button] = down;
}

ButtonId click_recognizer_get_button_id(ClickRecognizerRef recognizer) {
  return (intptr_t)recognizer;
}

static void prv_press(ButtonId button, bool hold) {
  if (!s_window->scroll) {
    // PebbleOS closes a window with Back.
    if (button == BUTTON_ID_BACK) window_stack_pop(true);
    return;
  }
  s_window->scroll->callbacks.click_config_provider(s_window);
  ClickHandler handler = (hold ? s_window->hold : s_window->click)[button];
  handler((ClickRecognizerRef)(intptr_t)button, NULL);
}

// A finger, which only taps.

static TouchServiceHandler s_touch;
static void* s_touched;

void touch_service_subscribe(TouchServiceHandler handler, void* context) {
  s_touch = handler;
  s_touched = context;
}

void touch_service_unsubscribe(void) { s_touch = NULL; }

static void prv_tap(int16_t y) {
  TouchEvent event = {.type = TouchEvent_Touchdown, .x = PBL_DISPLAY_WIDTH / 2, .y = y};
  s_touch(&event, s_touched);
  event.type = TouchEvent_Liftoff;
  s_touch(&event, s_touched);
}

// The actions of the last menu that opened.
struct ActionMenuItem {
  char label[16];
  ActionMenuPerformActionCb perform;
  void* data;
};
static ActionMenuItem s_actions[8];
static int s_action_count;

ActionMenuLevel* action_menu_level_create(uint16_t max_items) {
  s_action_count = 0;
  return NULL;
}

ActionMenuItem* action_menu_level_add_action(ActionMenuLevel* level, const char* label,
                                             ActionMenuPerformActionCb perform, void* data) {
  ActionMenuItem* item = &s_actions[s_action_count++];
  *item = (ActionMenuItem){.perform = perform, .data = data};
  snprintf(item->label, sizeof(item->label), "%s", label);
  return item;
}

void* action_menu_item_get_action_data(const ActionMenuItem* item) { return item->data; }

static void prv_choose(const char* label) {
  for (int i = 0; i < s_action_count; i++) {
    const ActionMenuItem* item = &s_actions[i];
    if (!strncmp(item->label, label, strlen(item->label))) item->perform(NULL, item, NULL);
  }
}

static void prv_obey(const char* line) {
  char name[8];
  int start;
  sscanf(line, "%7s %n", name, &start);
  const char* rest = line + start;
  const int number = atoi(rest);
  if (!strcmp(name, "press")) prv_press(number, false);
  if (!strcmp(name, "hold")) prv_press(number, true);
  if (!strcmp(name, "tap")) prv_tap(number);
  if (!strcmp(name, "choose")) prv_choose(rest);
  if (!strcmp(name, "connect")) s_connection_changed(s_connected = number);
  if (!strcmp(name, "talk")) prv_talk(number);
  if (!strcmp(name, "wait")) prv_wait(number);
  if (!strcmp(name, "memory")) s_free = number;
  if (!strcmp(name, "packet")) prv_receive(rest);
  if (!strcmp(name, "sent")) {
    s_sending = false;
    s_sent(&s_outbox, NULL);
  }
  if (!strcmp(name, "failed")) {
    s_sending = false;
    s_failed(&s_outbox, APP_MSG_SEND_TIMEOUT, NULL);
  }
  if (!strcmp(name, "screen")) prv_draw(&s_window->root, (GContext){.bottom = PBL_DISPLAY_HEIGHT});
}

// From unistd.h, which doesn't go together with pebble.h.
unsigned alarm(unsigned seconds);

void app_event_loop(void) {
  static char* line;
  static size_t size;
  alarm(TIME_LIMIT_S);
  do {
    dprintf(1, ".\n");
  } while (getline(&line, &size, stdin) > 0 && (prv_obey(line), s_window));
  free(s_outbox.dictionary);
}
