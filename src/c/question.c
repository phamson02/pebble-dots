#include "question.h"

#include "chat.h"
#include "phone.h"
#include "profile.h"
#include "recorder.h"
#include "util.h"
#include "voice.h"

#define SEND_TRIES 10
#define SEND_RETRY_MS 500
#define REFRESH_MS 10000
#define REFRESH_LIMIT 30
#define TRANSCRIBE_LIMIT_MS (90 * 1000)
#define SEND_LIMIT_MS (60 * 1000)
#define ANSWER_LIMIT_MS (6 * 60 * 1000)

// Typing, connection status and read receipts can all change while we wait.
typedef enum { Idle, Transcribing, Sending, Waiting, Failed } Phase;

static Phase s_phase;
static State s_activity;
static int32_t s_turn;
static int32_t s_read_turn;
static char s_text[QUESTION_SIZE];
static int32_t s_reply_to;
static bool s_phone_is_ios;
static AppTimer* s_retry_timer;
static AppTimer* s_refresh_timer;
static AppTimer* s_limit_timer;
static int s_tries_left;
static int s_refreshes_left;

bool question_sending(void) { return s_phase == Sending || s_phase == Transcribing; }

bool question_waiting(void) { return question_sending() || s_phase == Waiting; }

State question_display(void) {
  switch (s_phase) {
    case Sending:
      return StateSending;
    case Transcribing:
      return StateTranscribing;
    case Failed:
      return StateFailed;
    default:
      return s_activity;
  }
}

// A typing signal can expire or arrive before the Dot has read the question.
Receipt question_receipt(int32_t number) {
  if (number != -s_turn || (s_phase != Sending && s_phase != Waiting)) return ReceiptNone;
  if (s_read_turn == s_turn) return ReceiptRead;
  return s_phase == Sending ? ReceiptSending : ReceiptSent;
}

void question_read(int32_t turn) {
  if (turn <= 0 || turn != s_turn || turn == s_read_turn || !question_waiting()) return;
  s_read_turn = turn;
  profile_turn("receipt", turn);
  chat_refresh();
}

// Turn 0 belongs to no question, so it can't end the wait for one.
static bool prv_current(int32_t turn) {
  return turn ? turn == s_turn : !s_text[0] && !question_waiting();
}

void question_cancel_timers(void) {
  cancel_timer(&s_retry_timer);
  cancel_timer(&s_refresh_timer);
  cancel_timer(&s_limit_timer);
}

static void prv_idle(void) {
  question_cancel_timers();
  s_phase = Idle;
  s_activity = StateIdle;
  s_text[0] = '\0';
}

// Only the follow-up dots end. Text can still follow a reaction, so an iOS app keeps its nudges.
static void prv_end_followup(void) {
  cancel_timer(&s_limit_timer);
  s_activity = StateIdle;
  chat_refresh();
}

static void prv_fail(const char* error) {
  question_cancel_timers();
  if (s_phase == Transcribing) recorder_cancel();
  s_phase = Failed;
  chat_show_error(error);
}

static void prv_timeout(void* context) {
  s_limit_timer = NULL;
  if (s_phase == Idle) {
    // Follow-up dots expire quietly. The original answer has already arrived.
    prv_end_followup();
  } else {
    prv_fail("No reply from your phone");
  }
}

static void prv_wait(Phase phase, uint32_t limit) {
  s_phase = phase;
  cancel_timer(&s_limit_timer);
  s_limit_timer = app_timer_register(limit, prv_timeout, NULL);
  chat_status_changed();
}

// Nudge the iOS app when phone-side polling is paused.
static void prv_refresh(void* context) {
  s_refresh_timer = NULL;
  s_refreshes_left--;
  if (!voice_open() && !recorder_busy()) phone_refresh(s_turn);
  if (s_refreshes_left) s_refresh_timer = app_timer_register(REFRESH_MS, prv_refresh, NULL);
}

static void prv_send(void* context) {
  s_retry_timer = NULL;
  if (!question_sending()) return;
  if (!phone_ask(s_turn, s_text, s_reply_to)) {
    question_send_failed(s_turn);
  } else if (s_phone_is_ios && !s_refresh_timer && s_refreshes_left) {
    s_refresh_timer = app_timer_register(REFRESH_MS, prv_refresh, NULL);
  }
}

void question_send_failed(int32_t turn) {
  if (turn != s_turn || !question_sending() || s_retry_timer) return;
  if (--s_tries_left > 0) {
    s_retry_timer = app_timer_register(SEND_RETRY_MS, prv_send, NULL);
  } else {
    prv_fail("Can't reach your phone");
  }
}

static void prv_recording_sent(void) {
  profile_turn("flushed", s_turn);
  prv_send(NULL);
}

static void prv_start(Phase phase) {
  vibes_short_pulse();
  question_cancel_timers();
  s_tries_left = SEND_TRIES;
  s_refreshes_left = REFRESH_LIMIT;
  if (phase == Transcribing) {
    prv_wait(Transcribing, TRANSCRIBE_LIMIT_MS);
    recorder_flush(prv_recording_sent);
  } else {
    prv_wait(Sending, SEND_LIMIT_MS);
    prv_send(NULL);
  }
}

// Canceling a follow-up recording leaves the previous question waiting and retryable.
void question_listen(void) {
  if (s_phase == Failed) prv_idle();
}

void question_recording_failed(const char* error) {
  // Select should start a new recording, not resend an earlier question.
  s_text[0] = '\0';
  prv_fail(error);
}

void question_recorded(void) {
  s_turn++;
  profile_turn("submit", s_turn);
  s_text[0] = '\0';
  s_reply_to = 0;
  prv_start(Transcribing);
}

void question_reply(const char* text, int32_t number) {
  s_turn++;
  snprintf(s_text, sizeof(s_text), "%s", text);
  s_reply_to = number;
  chat_add_question(s_text, s_turn);
  prv_start(Sending);
}

bool question_retry(void) {
  if (s_phase != Failed || !s_text[0]) return false;
  prv_start(Sending);
  return true;
}

void question_transcript(int32_t turn, const char* text) {
  if (turn != s_turn || s_phase != Transcribing) return;
  if (strlen(text) >= sizeof(s_text) || !chat_add_question(text, s_turn)) {
    prv_fail("Could not display question");
    return;
  }
  profile_turn("transcript", turn);
  strcpy(s_text, text);
  prv_wait(Sending, SEND_LIMIT_MS);
}

void question_status(int32_t turn, State status, const char* emoji) {
  if (!prv_current(turn)) return;
  chat_set_emoji(emoji);
  if (question_waiting() &&
      (status == StateSent || status == StateTyping || status == StatePolling)) {
    if (s_phase != Waiting) profile_turn("accepted", turn);
    s_activity = status;
    prv_wait(Waiting, ANSWER_LIMIT_MS);
  } else if (s_phase == Idle && s_activity != status) {
    if (status == StateFollowup) {
      s_activity = status;
      prv_wait(Idle, ANSWER_LIMIT_MS);
    } else if (status == StateIdle) {
      prv_end_followup();
    }
  }
}

void question_error(int32_t turn, const char* error) {
  if (turn == s_turn && (s_text[0] || question_waiting())) prv_fail(error);
}

void question_reaction(int32_t turn, int32_t number, const char* emoji, bool live) {
  // A reaction can be the entire answer, including after the watch timed out.
  const bool answer =
      emoji[0] && turn > 0 && turn == s_turn && number == -turn &&
      (s_phase == Waiting || s_phase == Sending || (s_phase == Failed && s_text[0]));
  const ChatChange change = chat_store_reaction(number, emoji);
  if (change == ChatIgnored || change == ChatNoRoom) return;
  profile_turn(emoji[0] ? "reaction" : "unreact", turn);
  if (answer) {
    prv_idle();
    // Text can still follow, and a paused iOS app needs the nudges to fetch it.
    if (s_phone_is_ios && s_refreshes_left) {
      s_refresh_timer = app_timer_register(REFRESH_MS, prv_refresh, NULL);
    }
  }
  if (answer || (live && change == ChatAdded)) {
    chat_show_reaction(answer);
  } else {
    chat_refresh();
  }
}

bool question_latest(int32_t turn, bool mine, const char* text, int32_t number, time_t sent,
                     bool edit) {
  const bool current = prv_current(turn);
  // While the question is open, the chat can't have its answer yet, so an edit brings all of it.
  const bool open = current && s_text[0];
  const ChatChange change = chat_store_latest(mine, text, number, sent, edit && !open);
  if (change == ChatIgnored) return true;
  if (change == ChatNoRoom) {
    // Making room can move the chat, but an older turn cannot fail the current one.
    if (current) {
      prv_fail("Message too large");
    } else {
      chat_refresh();
    }
    return false;
  }
  const bool first = change == ChatAdded;
  const bool answer = first && !mine && current && question_waiting();
  if (answer) profile_answer(turn, number);
  if (!mine && current && (first || question_display() == StateFollowup)) prv_idle();
  chat_show_latest(mine, first, answer);
  return true;
}

// The phone no longer knows the last question. Sending it again could post it twice.
// A recording has not become a question yet.
void question_clear(void) {
  chat_clear();
  if (s_phase == Transcribing) return;
  s_text[0] = '\0';
  if (s_phase == Sending) prv_fail("Question interrupted");
  if (s_phase != Failed) {
    prv_idle();
    chat_refresh();
  }
}

void question_ready(bool is_ios) {
  profile_once(PhoneReady);
  s_phone_is_ios = is_ios;
  if (!is_ios) cancel_timer(&s_refresh_timer);
  // The new phone session cannot retry the old text. Keep local recording errors visible.
  if (s_phase == Failed && s_text[0]) prv_idle();
  question_clear();
  recorder_phone_ready();
}

void question_set_connected(bool connected) {
  const bool reconnected = chat_needs_setup() && connected;
  chat_set_needs_setup(!connected);
  if (!connected) {
    s_text[0] = '\0';
    if (question_waiting() || s_phase == Failed) {
      prv_fail("Open Dots settings in Pebble");
      return;
    }
    prv_idle();
  } else if (reconnected && s_phase == Failed) {
    prv_idle();
  }
  chat_refresh();
}
