#include "chat.h"
#include "phone.h"
#include "recorder.h"
#include "sound.h"
#include "theme.h"
#include "util.h"
#include "voice.h"

#define GLANCE_SIZE 64
#define SEND_TRIES 10
#define SEND_RETRY_MS 500
#define REFRESH_MS 10000
#define REFRESH_LIMIT 30
#define CONNECTED_KEY 1

static Window* s_window;
static AppTimer* s_retry_timer;
static AppTimer* s_refresh_timer;
static int32_t s_turn;
static char s_question[QUESTION_SIZE];
static int32_t s_reply_to;
static char s_dot_name[GLANCE_SIZE];
static bool s_named;
static int s_tries_left;
static int s_refreshes_left;
static bool s_phone_is_ios;

static void prv_send_question(void* context);

// Turn 0 belongs to no question, so it can't end the wait for one.
static bool prv_current(int32_t turn) {
  return turn ? turn == s_turn : !s_question[0] && !chat_waiting();
}

// Send a message to nudge the iOS app when phone-side polling is paused.
static void prv_refresh(void* context) {
  s_refresh_timer = NULL;
  if (!chat_waiting() || !s_refreshes_left) return;
  s_refreshes_left--;
  if (!voice_open() && !recorder_busy()) phone_refresh(s_turn);
  if (s_refreshes_left) s_refresh_timer = app_timer_register(REFRESH_MS, prv_refresh, NULL);
}

static void prv_retry(void) {
  if (--s_tries_left > 0) {
    s_retry_timer = app_timer_register(SEND_RETRY_MS, prv_send_question, NULL);
  } else {
    chat_fail("Can't reach your phone");
  }
}

static void prv_send_question(void* context) {
  s_retry_timer = NULL;
  if (!chat_sending()) return;
  if (!phone_ask(s_turn, s_question, s_reply_to)) {
    prv_retry();
  } else if (s_phone_is_ios && !s_refresh_timer && s_refreshes_left) {
    s_refresh_timer = app_timer_register(REFRESH_MS, prv_refresh, NULL);
  }
}

static void prv_send_failed(void) {
  if (chat_sending()) prv_retry();
}

static void prv_history_failed(void) { chat_finish_history(HistoryFailed); }

static void prv_forget_question(void) {
  s_question[0] = '\0';
  if (chat_state() != StateFailed) chat_set_state(StateIdle);
}

// Another chat, or phone code that restarted while Dots stayed open. Neither knows the last
// question, so asking it again could send it twice. A recording has not become a question yet.
static void prv_clear(void) {
  chat_clear();
  if (chat_state() == StateTranscribing) return;
  if (chat_sending()) chat_fail("Question interrupted");
  prv_forget_question();
}

static void prv_phone_ready(bool is_ios) {
  s_phone_is_ios = is_ios;
  if (!is_ios) cancel_timer(&s_refresh_timer);
  prv_clear();
  recorder_phone_ready();
}

static void prv_start_sending(State state) {
  vibes_short_pulse();
  s_tries_left = SEND_TRIES;
  cancel_timer(&s_refresh_timer);
  s_refreshes_left = REFRESH_LIMIT;
  chat_set_state(state);
}

static void prv_ask(void) {
  prv_start_sending(StateSending);
  prv_send_question(NULL);
}

static void prv_recording_sent(void) { prv_send_question(NULL); }

static void prv_send_recording(void) {
  if (!voice_send()) return;
  cancel_timer(&s_retry_timer);
  s_turn++;
  s_question[0] = '\0';
  s_reply_to = 0;
  prv_start_sending(StateTranscribing);
  recorder_flush(prv_recording_sent);
}

static void prv_reply(const char* text, int32_t number) {
  sound_stop();
  s_turn++;
  snprintf(s_question, sizeof(s_question), "%s", text);
  s_reply_to = number;
  chat_add_question(s_question, s_turn);
  prv_ask();
}

static void prv_set_connected(bool connected) {
  if (connected != persist_read_bool(CONNECTED_KEY)) {
    persist_write_bool(CONNECTED_KEY, connected);
  }
  if (!connected) voice_close();
  chat_set_needs_setup(!connected);
  if (!connected) prv_forget_question();
}

static void prv_read_aloud(int32_t number) {
  sound_stop();
  if (phone_speak(number) && number) vibes_short_pulse();
}

static void prv_sound(const uint8_t* data, uint16_t length, bool first, bool last) {
  if (!voice_open() && !recorder_busy()) sound_receive(data, length, first, last);
}

static void prv_reading_ended(bool failed) {
  sound_stop();
  if (failed) vibes_double_pulse();
}

static void prv_listen(void) {
  if (sound_playing()) prv_read_aloud(0);
  if (chat_state() == StateFailed) {
    chat_set_state(StateIdle);
  }
  s_question[0] = '\0';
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

static bool prv_latest(int32_t turn, bool mine, const char* text, int32_t number, time_t sent) {
  if (!chat_show_latest(mine, text, number, sent, prv_current(turn), voice_open())) return false;
  // An edit to an earlier reply doesn't end the wait.
  if (chat_state() == StateIdle) s_question[0] = '\0';
  return true;
}

static void prv_transcript(int32_t turn, const char* text) {
  if (turn != s_turn || chat_state() != StateTranscribing) return;
  if (strlen(text) >= sizeof(s_question) || !chat_add_question(text, s_turn)) {
    chat_fail("Could not display question");
    return;
  }
  strcpy(s_question, text);
  chat_set_state(StateSending);
}

static void prv_status(int32_t turn, State next, const char* emoji) {
  if (!prv_current(turn)) return;
  chat_set_emoji(emoji);
  if (chat_waiting() && (next == StateSent || next == StateTyping || next == StatePolling)) {
    chat_set_state(next);
  } else if ((chat_state() == StateIdle && next == StateFollowup) ||
             (chat_state() == StateFollowup && next == StateIdle)) {
    chat_set_state(next);
  }
}

static void prv_error(int32_t turn, const char* error) {
  if (turn == s_turn && (s_question[0] || chat_waiting())) chat_fail(error);
}

static void prv_history(HistoryStatus status) {
  prv_set_connected(status != HistorySetup);
  chat_finish_history(status);
}

static void prv_select_click(ClickRecognizerRef recognizer, void* context) {
  if (voice_open()) {
    prv_send_recording();
  } else if (chat_state() != StateFailed) {
    chat_open_selected();
  } else if (s_question[0]) {
    prv_ask();
  } else if (!chat_needs_setup()) {
    prv_listen();
  }
}

static void prv_select_hold(ClickRecognizerRef recognizer, void* context) {
  if (voice_open()) {
    prv_select_click(recognizer, context);
  } else if (!chat_sending() && !chat_needs_setup()) {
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

  phone_open((PhoneHandlers){
      .ready = prv_phone_ready,
      .clear = prv_clear,
      .remove = chat_remove,
      .name = prv_set_dot_name,
      .color = prv_set_color,
      .transcript = prv_transcript,
      .status = prv_status,
      .error = prv_error,
      .history = prv_history,
      .older = chat_show_history,
      .latest = prv_latest,
      .sound = prv_sound,
      .reading_ended = prv_reading_ended,
      .send_failed = prv_send_failed,
      .history_failed = prv_history_failed,
      .packet_done = recorder_packet_done,
  });

  if (persist_read_bool(CONNECTED_KEY)) {
    prv_listen();
  } else {
    chat_set_needs_setup(true);
  }
}

static void prv_deinit(void) {
  if (s_named) app_glance_reload(prv_update_glance, NULL);
  cancel_timer(&s_retry_timer);
  cancel_timer(&s_refresh_timer);
  voice_close();
  window_destroy(s_window);
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
}
