#include "phone.h"

#define PACKET_SIZE (QUESTION_SIZE + 64)

typedef enum {
  KindOlderQuestion = 0,
  KindOlderAnswer = 1,
  KindNewAnswer = 2,
  KindNewQuestion = 3,
} Kind;

static PhoneHandlers s_handlers;
static char s_incoming[TEXT_SIZE];
static int s_next_index;
static int32_t s_transfer;
static int32_t s_last_older;
static int32_t s_last_new;
static int32_t s_last_sound;

bool phone_ask(int32_t turn, const char* text, int32_t reply_to) {
  DictionaryIterator* iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return false;
  if (text[0]) {
    dict_write_cstring(iter, MESSAGE_KEY_QUESTION, text);
    dict_write_int32(iter, MESSAGE_KEY_NUMBER, reply_to);
  } else {
    dict_write_uint8(iter, MESSAGE_KEY_DICTATE, 1);
  }
  dict_write_int32(iter, MESSAGE_KEY_TURN, turn);
  return app_message_outbox_send() == APP_MSG_OK;
}

void phone_refresh(int32_t turn) {
  DictionaryIterator* iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return;
  dict_write_int32(iter, MESSAGE_KEY_REFRESH, turn);
  app_message_outbox_send();
}

bool phone_older(void) {
  DictionaryIterator* iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return false;
  dict_write_uint8(iter, MESSAGE_KEY_OLDER, 1);
  return app_message_outbox_send() == APP_MSG_OK;
}

bool phone_speak(int32_t number, int32_t reading) {
  DictionaryIterator* iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return false;
  dict_write_int32(iter, MESSAGE_KEY_SPEAK, number);
  dict_write_int32(iter, MESSAGE_KEY_READING, reading);
  return app_message_outbox_send() == APP_MSG_OK;
}

bool phone_sound(const uint8_t* data, uint16_t length, int32_t index) {
  DictionaryIterator* iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return false;
  dict_write_data(iter, MESSAGE_KEY_SOUND, data, length);
  dict_write_int32(iter, MESSAGE_KEY_INDEX, index);
  return app_message_outbox_send() == APP_MSG_OK;
}

static void prv_outbox_sent(DictionaryIterator* iter, void* context) {
  s_handlers.packet_done(true);
}

static void prv_outbox_failed(DictionaryIterator* iter, AppMessageResult reason, void* context) {
  const Tuple* turn = dict_find(iter, MESSAGE_KEY_TURN);
  const Tuple* reading = dict_find(iter, MESSAGE_KEY_READING);
  if (turn)
    s_handlers.send_failed(turn->value->int32);
  else if (reading)
    s_handlers.reading_ended(reading->value->int32, true);
  else if (dict_find(iter, MESSAGE_KEY_OLDER))
    s_handlers.history_failed();
  s_handlers.packet_done(false);
}

static void prv_receive_sound(DictionaryIterator* iter, int32_t reading, const Tuple* sound) {
  const Tuple* index = dict_find(iter, MESSAGE_KEY_INDEX);
  const Tuple* last = dict_find(iter, MESSAGE_KEY_LAST);
  const Tuple* transfer = dict_find(iter, MESSAGE_KEY_TRANSFER);
  if (!index || !last || !transfer || transfer->value->int32 == s_last_sound) return;
  s_last_sound = transfer->value->int32;
  s_handlers.sound(reading, sound->value->data, sound->length, index->value->int32 == 0,
                   last->value->int32);
}

static void prv_reaction(DictionaryIterator* iter, int32_t turn, bool live) {
  const Tuple* emoji = dict_find(iter, MESSAGE_KEY_REACTION);
  if (!emoji || emoji->type != TUPLE_CSTRING) return;
  const Tuple* number = dict_find(iter, MESSAGE_KEY_NUMBER);
  if (number) s_handlers.reaction(turn, number->value->int32, emoji->value->cstring, live);
}

static void prv_receive_chunk(DictionaryIterator* iter, Kind kind, int32_t turn) {
  const Tuple* text = dict_find(iter, MESSAGE_KEY_TEXT);
  const Tuple* index = dict_find(iter, MESSAGE_KEY_INDEX);
  const Tuple* last = dict_find(iter, MESSAGE_KEY_LAST);
  const Tuple* transfer = dict_find(iter, MESSAGE_KEY_TRANSFER);
  const Tuple* number = dict_find(iter, MESSAGE_KEY_NUMBER);
  const Tuple* sent = dict_find(iter, MESSAGE_KEY_TIME);
  if (!text || !index || !last || !transfer || !number || !sent) return;
  const bool answer = kind == KindNewAnswer;
  const bool new = answer || kind == KindNewQuestion;
  const int32_t id = transfer->value->int32;
  if (id == (new ? s_last_new : s_last_older)) {
    return;
  }
  if (index->value->int32 == 0) {
    s_transfer = id;
    s_incoming[0] = '\0';
    s_next_index = 0;
  }
  if (id != s_transfer || index->value->int32 != s_next_index) {
    if (answer && index->value->int32 > s_next_index) {
      s_handlers.error(turn, "Reply interrupted");
    }
    return;
  }
  s_next_index++;
  strncat(s_incoming, text->value->cstring, sizeof(s_incoming) - strlen(s_incoming) - 1);
  if (!last->value->int32) {
    return;
  }
  // A live reply can fill a gap before a more recent question.
  const Tuple* after = dict_find(iter, MESSAGE_KEY_AFTER);
  if (new && !after) {
    if (!s_handlers.latest(turn, !answer, s_incoming, number->value->int32, sent->value->int32,
                           dict_find(iter, MESSAGE_KEY_EDIT) != NULL))
      return;
  } else {
    const bool mine = kind == KindOlderQuestion || kind == KindNewQuestion;
    s_handlers.older(mine, s_incoming, number->value->int32, sent->value->int32,
                     after ? after->value->int32 : 0);
  }
  if (new)
    s_last_new = id;
  else
    s_last_older = id;
  // Replaying history or editing a bubble cannot answer a question.
  prv_reaction(iter, 0, false);
}

static void prv_inbox_received(DictionaryIterator* iter, void* context) {
  // The phone's code can restart while Dots stays open. Its transfer numbers then start again.
  if (dict_find(iter, MESSAGE_KEY_READY)) {
    s_last_older = s_last_new = s_last_sound = 0;
    const Tuple* ios = dict_find(iter, MESSAGE_KEY_IOS);
    s_handlers.ready(ios && ios->value->int32 == 1);
  }
  if (dict_find(iter, MESSAGE_KEY_CLEAR)) s_handlers.clear();
  const Tuple* remove = dict_find(iter, MESSAGE_KEY_REMOVE);
  if (remove) s_handlers.remove(remove->value->int32);
  const Tuple* name = dict_find(iter, MESSAGE_KEY_DOT_NAME);
  if (name) s_handlers.name(name->value->cstring);
  const Tuple* color = dict_find(iter, MESSAGE_KEY_COLOR);
  if (color) s_handlers.color(color->value->int32);
  const Tuple* turn_tuple = dict_find(iter, MESSAGE_KEY_TURN);
  const int32_t turn = turn_tuple ? turn_tuple->value->int32 : 0;
  const Tuple* kind = dict_find(iter, MESSAGE_KEY_KIND);
  if (kind)
    prv_receive_chunk(iter, kind->value->int32, turn);
  else
    prv_reaction(iter, turn, true);
  const Tuple* question = dict_find(iter, MESSAGE_KEY_QUESTION);
  if (question && question->type == TUPLE_CSTRING) {
    s_handlers.transcript(turn, question->value->cstring);
  }
  const Tuple* status = dict_find(iter, MESSAGE_KEY_STATUS);
  if (status) {
    const Tuple* emoji = dict_find(iter, MESSAGE_KEY_EMOJI);
    s_handlers.status(turn, status->value->int32, emoji ? emoji->value->cstring : "");
  }
  const Tuple* read = dict_find(iter, MESSAGE_KEY_READ);
  if (read && read->value->int32 == 1) s_handlers.read_receipt(turn);
  const Tuple* error = dict_find(iter, MESSAGE_KEY_ERROR);
  if (error) s_handlers.error(turn, error->value->cstring);
  const Tuple* more = dict_find(iter, MESSAGE_KEY_MORE);
  if (more) s_handlers.history(more->value->int32);
  const Tuple* sound = dict_find(iter, MESSAGE_KEY_SOUND);
  const Tuple* reading_tuple = dict_find(iter, MESSAGE_KEY_READING);
  const int32_t reading = reading_tuple ? reading_tuple->value->int32 : 0;
  if (sound) prv_receive_sound(iter, reading, sound);
  const Tuple* ended = dict_find(iter, MESSAGE_KEY_SPEAK);
  if (ended) s_handlers.reading_ended(reading, ended->value->int32);
}

void phone_open(PhoneHandlers handlers) {
  s_handlers = handlers;
  app_message_register_inbox_received(prv_inbox_received);
  app_message_register_outbox_sent(prv_outbox_sent);
  app_message_register_outbox_failed(prv_outbox_failed);
  app_message_open(PACKET_SIZE, PACKET_SIZE);
}
