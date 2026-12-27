#include "chat.h"
#include "phone.h"
#include "profile.h"
#include "question.h"
#include "recorder.h"
#include "sound.h"
#include "theme.h"
#include "voice.h"

#define GLANCE_SIZE 64
#define CONNECTED_KEY 1

static Window* s_window;
static char s_dot_name[GLANCE_SIZE];
static bool s_named;

static void prv_history_failed(void) { chat_finish_history(HistoryFailed); }

static void prv_send_recording(void) {
  if (voice_send()) question_recorded();
}

static void prv_reply(const char* text, int32_t number) {
  sound_stop();
  question_reply(text, number);
}

static void prv_set_connected(bool connected) {
  if (connected != persist_read_bool(CONNECTED_KEY)) {
    persist_write_bool(CONNECTED_KEY, connected);
  }
  if (!connected) voice_close();
  question_set_connected(connected);
}

// PebbleOS reports a lost phone after 25 seconds, and a phone that is back at once.
static void prv_phone_changed(bool here) {
  if (!here) {
    voice_close();
    sound_stop();
  }
  chat_set_away(!here);
}

// Nothing works without the phone, so point at the text that says so.
static bool prv_refuse_away(void) {
  if (!chat_away()) return false;
  vibes_short_pulse();
  chat_show_end();
  return true;
}

static void prv_read_aloud(int32_t number) {
  if (!number) {
    sound_cancel();
  } else if (!prv_refuse_away()) {
    sound_read(number);
  }
}

static void prv_sound(int32_t reading, const uint8_t* data, uint16_t length, bool first,
                      bool last) {
  if (!voice_open() && !recorder_busy()) sound_receive(reading, data, length, first, last);
}

static void prv_listen(void) {
  sound_cancel();
  question_listen();
  voice_start();
  chat_collapse();
}

static void prv_update_glance(AppGlanceReloadSession* session, size_t limit, void* context) {
  if (limit && s_dot_name[0]) {
    const AppGlanceSlice slice = {
        .layout = {.icon = APP_GLANCE_SLICE_DEFAULT_ICON, .subtitle_template_string = s_dot_name},
        .expiration_time = APP_GLANCE_SLICE_NO_EXPIRATION,
    };
    app_glance_add_slice(session, slice);
  }
}

static void prv_set_dot_name(const char* name) {
  size_t length = strlen(name);
  if (length >= sizeof(s_dot_name)) {
    length = sizeof(s_dot_name) - 1;
    while (length && (name[length] & 0xc0) == 0x80) length--;
  }
  memcpy(s_dot_name, name, length);
  s_dot_name[length] = '\0';
  s_named = true;
}

static void prv_set_color(int32_t color) {
  theme_set(color);
  layer_mark_dirty(window_get_root_layer(s_window));
}

static void prv_history(HistoryStatus status) {
  prv_set_connected(status != HistorySetup);
  chat_finish_history(status);
}

static void prv_select_click(ClickRecognizerRef recognizer, void* context) {
  if (voice_open()) {
    prv_send_recording();
  } else if (question_display() != StateFailed) {
    chat_open_selected();
  } else if (!chat_needs_setup() && !prv_refuse_away() && !question_retry()) {
    prv_listen();
  }
}

static void prv_select_hold(ClickRecognizerRef recognizer, void* context) {
  if (voice_open()) {
    prv_select_click(recognizer, context);
  } else if (!question_sending() && !chat_needs_setup() && !prv_refuse_away()) {
    prv_listen();
  }
}

static void prv_back_click(ClickRecognizerRef recognizer, void* context) {
  if (voice_open()) {
    voice_close();
  } else {
    window_stack_pop(true);
  }
}

static void prv_window_load(Window* window) {
  chat_load(window, (ChatHandlers){
                        .select = prv_select_click,
                        .listen = prv_select_hold,
                        .back = prv_back_click,
                        .read_aloud = prv_read_aloud,
                        .reply = prv_reply,
                        .older = phone_older,
                    });
  voice_load(window, prv_send_recording);
}

static void prv_window_unload(Window* window) {
  voice_unload();
  chat_unload(window);
}

static void prv_init(void) {
  app_touch_navigation_enable(true);
  theme_load();
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){
                                           .load = prv_window_load,
                                           .appear = chat_appear,
                                           .disappear = chat_disappear,
                                           .unload = prv_window_unload,
                                       });
  window_stack_push(s_window, false);
  profile_once(WindowLoaded);

  phone_open((PhoneHandlers){
      .ready = question_ready,
      .clear = question_clear,
      .remove = chat_remove,
      .name = prv_set_dot_name,
      .color = prv_set_color,
      .transcript = question_transcript,
      .status = question_status,
      .read_receipt = question_read,
      .reaction = question_reaction,
      .error = question_error,
      .history = prv_history,
      .older = chat_show_history,
      .latest = question_latest,
      .sound = prv_sound,
      .reading_ended = sound_ended,
      .reading_failed = sound_request_failed,
      .send_failed = question_send_failed,
      .history_failed = prv_history_failed,
      .packet_done = recorder_packet_done,
  });

  connection_service_subscribe(
      (ConnectionHandlers){.pebble_app_connection_handler = prv_phone_changed});
  chat_set_away(!connection_service_peek_pebble_app_connection());

  if (persist_read_bool(CONNECTED_KEY)) {
    if (!chat_away()) prv_listen();
  } else {
    question_set_connected(false);
  }
}

static void prv_deinit(void) {
  connection_service_unsubscribe();
  if (s_named) app_glance_reload(prv_update_glance, NULL);
  question_cancel_timers();
  voice_close();
  window_destroy(s_window);
}

int main(void) {
  profile_start();
  prv_init();
  app_event_loop();
  prv_deinit();
}
