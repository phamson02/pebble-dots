#include "chat.h"

#define QUESTION_SIZE 512
#define TEXT_SIZE 9101
#define GLANCE_SIZE 64
#define INBOX_SIZE 2048
#define OUTBOX_SIZE (QUESTION_SIZE + 64)
#define SEND_TRIES 10
#define SEND_RETRY_MS 500
#define CONNECTED_KEY 1

typedef enum {
  KindOlderQuestion,
  KindOlderAnswer,
  KindAnswer,
} Kind;

static Window* s_window;
static DictationSession* s_dictation;
static AppTimer* s_retry_timer;
static int32_t s_turn;
static char s_question[QUESTION_SIZE];
static char s_incoming[TEXT_SIZE];
static int s_next_index;
static int32_t s_transfer;
static int32_t s_last_older;
static int32_t s_last_answer;
static char s_dot_name[GLANCE_SIZE];
static int s_tries_left;

static void prv_send_question(void* context);

static void prv_retry(void) {
  if (--s_tries_left > 0) {
    s_retry_timer = app_timer_register(SEND_RETRY_MS, prv_send_question, NULL);
  } else {
    chat_fail("Can't reach your phone");
  }
}

static void prv_send_question(void* context) {
  DictionaryIterator* iter;

  s_retry_timer = NULL;
  if (chat_state() != StateSending) {
    return;
  }
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) {
    prv_retry();
    return;
  }
  dict_write_cstring(iter, MESSAGE_KEY_QUESTION, s_question);
  dict_write_int32(iter, MESSAGE_KEY_TURN, s_turn);
  if (app_message_outbox_send() != APP_MSG_OK) {
    prv_retry();
  }
}

static void prv_outbox_failed(DictionaryIterator* iter, AppMessageResult reason, void* context) {
  if (dict_find(iter, MESSAGE_KEY_QUESTION)) {
    if (chat_state() == StateSending) {
      prv_retry();
    }
  } else {
    chat_finish_history(HistoryFailed);
  }
}

static void prv_ask(void) {
  s_tries_left = SEND_TRIES;
  chat_set_state(StateSending);
  prv_send_question(NULL);
}

static void prv_dictation_done(DictationSession* session, DictationSessionStatus status,
                               char* transcription, void* context) {
  if (status == DictationSessionStatusSuccess) {
    if (s_retry_timer) {
      app_timer_cancel(s_retry_timer);
      s_retry_timer = NULL;
    }
    s_turn++;
    strncpy(s_question, transcription, sizeof(s_question) - 1);
    if (!chat_add_question(s_question)) {
      s_question[0] = '\0';
      chat_fail("Out of memory");
      return;
    }
    prv_ask();
  }
}

static void prv_set_connected(bool connected) {
  if (connected != persist_read_bool(CONNECTED_KEY)) {
    persist_write_bool(CONNECTED_KEY, connected);
  }
  if (!connected && s_dictation) {
    dictation_session_stop(s_dictation);
  }
  chat_set_needs_setup(!connected);
}

static void prv_listen(void) {
  if (chat_state() == StateFailed) {
    chat_set_state(StateIdle);
  }
  if (!s_dictation || dictation_session_start(s_dictation) != DictationSessionStatusSuccess) {
    chat_fail("Dictation isn't available");
  }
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
}

static void prv_receive_chunk(DictionaryIterator* iter, Kind kind) {
  const Tuple* text = dict_find(iter, MESSAGE_KEY_TEXT);
  const Tuple* index = dict_find(iter, MESSAGE_KEY_INDEX);
  const Tuple* last = dict_find(iter, MESSAGE_KEY_LAST);
  const Tuple* transfer = dict_find(iter, MESSAGE_KEY_TRANSFER);
  if (!text || !index || !last || !transfer) return;
  const bool answer = kind == KindAnswer;
  const int32_t id = transfer->value->int32;
  if (id == (answer ? s_last_answer : s_last_older)) {
    return;
  }
  if (index->value->int32 == 0) {
    s_transfer = id;
    s_incoming[0] = '\0';
    s_next_index = 0;
  }
  if (id != s_transfer || index->value->int32 != s_next_index) {
    if (answer && s_question[0] && index->value->int32 > s_next_index) {
      chat_fail("Reply interrupted");
    }
    return;
  }
  s_next_index++;
  strncat(s_incoming, text->value->cstring, sizeof(s_incoming) - strlen(s_incoming) - 1);
  if (!last->value->int32) {
    return;
  }
  if (answer) {
    if (chat_show_answer(s_incoming)) {
      s_question[0] = '\0';
      s_last_answer = id;
    }
  } else {
    chat_prepend(kind == KindOlderQuestion, s_incoming);
    s_last_older = id;
  }
}

static void prv_inbox_received(DictionaryIterator* iter, void* context) {
  const Tuple* name = dict_find(iter, MESSAGE_KEY_DOT_NAME);
  if (name) prv_set_dot_name(name->value->cstring);
  const Tuple* turn = dict_find(iter, MESSAGE_KEY_TURN);
  if (turn && turn->value->int32 != s_turn) {
    return;
  }
  const Tuple* status = dict_find(iter, MESSAGE_KEY_STATUS);
  const Tuple* error = dict_find(iter, MESSAGE_KEY_ERROR);
  const Tuple* more = dict_find(iter, MESSAGE_KEY_MORE);
  if (status && s_question[0] &&
      (status->value->int32 == StateSent || status->value->int32 == StateTyping)) {
    chat_set_state(status->value->int32);
  }
  if (error && s_question[0]) {
    chat_fail(error->value->cstring);
  }
  if (more) {
    prv_set_connected(more->value->int32 != HistorySetup);
    chat_finish_history(more->value->int32);
  }

  const Tuple* kind = dict_find(iter, MESSAGE_KEY_KIND);
  if (kind) prv_receive_chunk(iter, kind->value->int32);
}

static void prv_select_click(ClickRecognizerRef recognizer, void* context) {
  if (chat_waiting() || (chat_needs_setup() && !s_question[0])) {
    return;
  }
  if (chat_state() == StateFailed && s_question[0]) {
    prv_ask();
  } else {
    prv_listen();
  }
}

static void prv_window_load(Window* window) { chat_load(window, prv_select_click); }

static void prv_init(void) {
  app_touch_navigation_enable(true);
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){
                                           .load = prv_window_load,
                                           .unload = chat_unload,
                                       });
  window_stack_push(s_window, false);

  app_message_register_inbox_received(prv_inbox_received);
  app_message_register_outbox_failed(prv_outbox_failed);
  app_message_open(INBOX_SIZE, OUTBOX_SIZE);

  s_dictation = dictation_session_create(QUESTION_SIZE, prv_dictation_done, NULL);
  if (s_dictation) {
    dictation_session_enable_confirmation(s_dictation, false);
  }
  if (persist_read_bool(CONNECTED_KEY)) {
    prv_listen();
  } else {
    chat_set_needs_setup(true);
  }
}

static void prv_deinit(void) {
  app_glance_reload(prv_update_glance, NULL);
  if (s_retry_timer) app_timer_cancel(s_retry_timer);
  if (s_dictation) {
    dictation_session_destroy(s_dictation);
  }
  window_destroy(s_window);
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
}
