#include <pebble.h>
#ifdef PBL_SPEAKER
#include "playback.h"
#define INBOX_SIZE 2048
#else
#define INBOX_SIZE 124
#endif

static Window* window;
static AppTimer* timer;
static uint16_t run_id;
static int attempts;
static int result, wasm;
static char clip[24];
static char timings[2][24];

enum { WAITING = 0, PASS = 1, ABSENT = 2, BAD_PCM = 10, TIMEOUT = 11, LINK_ERROR = 12 };

static const char* details[] = {"Testing phone", "",
                                "API missing",   "Mini compile",
                                "Mini execute",  "Fixture load",
                                "Opus compile",  "Opus instance",
                                "Opus init",     "Opus decode",
                                "PCM mismatch",  "No phone reply",
                                "Link setup"};

static void line(GContext* ctx, int y, int width, const char* text, const char* font) {
  graphics_draw_text(ctx, text, fonts_get_system_font(font), GRect(0, y, width, 34),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void draw(Layer* layer, GContext* ctx) {
  const GRect bounds = layer_get_bounds(layer);
  // The root layer owns the entire screen, including text from the previous state.
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  const int w = bounds.size.w;
  const int mid = bounds.size.h / 2;
  const bool pending = result == WAITING;
  const bool link = result >= TIMEOUT;
  const bool fallback = wasm > PASS;
  const char* title = pending          ? "WAIT"
                      : link           ? "RETRY"
                      : result != PASS ? "JS FAILED"
                      : fallback       ? "JS PASS"
                                       : "WASM PASS";
  char heading[24] = "Wasm Check";
  if (fallback) {
    snprintf(heading, sizeof(heading), wasm == ABSENT ? "NO WASM (%02d)" : "WASM failed (%02d)",
             wasm);
  }
  graphics_context_set_text_color(ctx, GColorBlack);
  line(ctx, mid - 74, w, heading, FONT_KEY_GOTHIC_18_BOLD);
  graphics_context_set_fill_color(ctx,
                                  PBL_IF_COLOR_ELSE(result == PASS    ? GColorDarkGreen
                                                    : pending || link ? GColorCobaltBlue
                                                                      : GColorDarkCandyAppleRed,
                                                    GColorBlack));
  graphics_fill_rect(ctx, GRect(0, mid - 46, w, 39), 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  line(ctx, mid - 46, w, title, FONT_KEY_GOTHIC_28_BOLD);
  graphics_context_set_text_color(ctx, GColorBlack);
  line(ctx, mid - 4, w, result == PASS ? timings[0] : details[result], FONT_KEY_GOTHIC_18_BOLD);
  char code[24];
  snprintf(code, sizeof(code), "Code %02d", result);
  line(ctx, mid + 16, w,
       result == PASS ? (clip[0] ? clip : timings[1])
       : pending      ? "Please wait"
                      : code,
       FONT_KEY_GOTHIC_18);
  if (result == PASS) {
#ifdef PBL_SPEAKER
    const char* audio = playback_status();
    line(ctx, mid + 36, w, audio ? audio : "Audio ready", FONT_KEY_GOTHIC_18_BOLD);
    line(ctx, mid + 58, w, playback_active() ? "Select to stop" : "Select to play",
         FONT_KEY_GOTHIC_14_BOLD);
#else
    line(ctx, mid + 36, w, "No speaker", FONT_KEY_GOTHIC_18_BOLD);
    line(ctx, mid + 58, w, "Select to retry", FONT_KEY_GOTHIC_14_BOLD);
#endif
  } else if (!pending)
    line(ctx, mid + 44, w, "Select to retry", FONT_KEY_GOTHIC_14_BOLD);
}

static void finish(int status) {
  if (timer) app_timer_cancel(timer);
  timer = NULL;
  result = status;
  layer_mark_dirty(window_get_root_layer(window));
}

static int value(DictionaryIterator* it, uint32_t key) {
  Tuple* tuple = dict_find(it, key);
  if (!tuple || (tuple->type != TUPLE_UINT && tuple->type != TUPLE_INT)) return -1;
  switch (tuple->length) {
    case 1:
      return tuple->value->uint8;
    case 2:
      return tuple->value->uint16;
    case 4:
      return tuple->value->int32;
    default:
      return -1;
  }
}

#ifdef PBL_SPEAKER
static uint16_t play_id;
#endif

static void receive(DictionaryIterator* it, void* context) {
#ifdef PBL_SPEAKER
  if (result == PASS && playback_active()) {
    if (value(it, MESSAGE_KEY_PLAY) != play_id) return;
    int ms = value(it, MESSAGE_KEY_CLIP_MS);
    if (ms >= 0) snprintf(clip, sizeof(clip), "Clip %d ms", ms);
    Tuple* sound = dict_find(it, MESSAGE_KEY_SOUND);
    const bool valid = sound && sound->type == TUPLE_BYTE_ARRAY;
    playback_receive(play_id, value(it, MESSAGE_KEY_INDEX), valid ? sound->value->data : NULL,
                     valid ? sound->length : 0, value(it, MESSAGE_KEY_ERROR));
    return;
  }
#endif
  if (result != WAITING || value(it, MESSAGE_KEY_RUN) != run_id) return;
  int status = value(it, MESSAGE_KEY_RESULT);
  int original = value(it, MESSAGE_KEY_WASM);
  if (status < PASS || status > BAD_PCM || original < PASS || original > BAD_PCM) return;
  if (original == PASS && status != PASS) return;
  if (status == PASS) {
    int init = value(it, MESSAGE_KEY_INIT_MS);
    int decode = value(it, MESSAGE_KEY_DECODE_MS);
    if (init < 0 || decode < 0) return;
    snprintf(timings[0], sizeof(timings[0]), "Init %d ms", init);
    snprintf(timings[1], sizeof(timings[1]), "Opus %d ms", decode);
  }
  wasm = original;
  finish(status);
}

static void poll(void* context) {
  timer = NULL;
  if (attempts++ >= 12) {
    finish(TIMEOUT);
    return;
  }
  DictionaryIterator* it;
  if (app_message_outbox_begin(&it) == APP_MSG_OK) {
    dict_write_uint16(it, MESSAGE_KEY_RUN, run_id);
    app_message_outbox_send();
  }
  timer = app_timer_register(1000, poll, NULL);
}

#ifdef PBL_SPEAKER
void playback_changed(void) { layer_mark_dirty(window_get_root_layer(window)); }

void playback_command(uint16_t id, bool stop) {
  DictionaryIterator* it;
  if (app_message_outbox_begin(&it) == APP_MSG_OK) {
    dict_write_uint16(it, stop ? MESSAGE_KEY_STOP : MESSAGE_KEY_PLAY, id);
    // The companion may have restarted since the test, especially while locked.
    if (!stop) dict_write_uint8(it, MESSAGE_KEY_USE_JS, wasm != PASS);
    app_message_outbox_send();
  }
}
#endif

static void start(ClickRecognizerRef recognizer, void* context) {
#ifdef PBL_SPEAKER
  if (playback_active()) return;
  playback_cancel();
#endif
  if (timer) return;
  wasm = WAITING;
  clip[0] = 0;
  if (result == LINK_ERROR && app_message_open(INBOX_SIZE, 32) != APP_MSG_OK) {
    finish(LINK_ERROR);
    return;
  }
  run_id = (run_id % 32767) + 1;
  attempts = 0;
  finish(WAITING);
  poll(NULL);
}

static void select_click(ClickRecognizerRef recognizer, void* context) {
#ifdef PBL_SPEAKER
  if (result == PASS) {
    if (playback_active())
      playback_cancel();
    else {
      play_id = play_id % 32767 + 1;
      clip[0] = 0;
      playback_start(play_id);
    }
    return;
  }
#endif
  start(recognizer, context);
}

static void clicks(void* context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
#ifdef PBL_SPEAKER
  window_single_click_subscribe(BUTTON_ID_UP, start);
#endif
}

int main(void) {
  window = window_create();
  window_set_background_color(window, GColorWhite);
  window_set_click_config_provider(window, clicks);
  layer_set_update_proc(window_get_root_layer(window), draw);
  window_stack_push(window, true);
  app_message_register_inbox_received(receive);
  run_id = (uint16_t)time(NULL);
#ifdef PBL_SPEAKER
  play_id = run_id;
#endif
  result = LINK_ERROR;
  start(NULL, NULL);
  app_event_loop();
#ifdef PBL_SPEAKER
  playback_cancel();
#endif
  if (timer) app_timer_cancel(timer);
  app_message_deregister_callbacks();
  window_destroy(window);
}
