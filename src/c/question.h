#pragma once

#include "chat_types.h"

bool question_sending(void);
bool question_waiting(void);
State question_display(void);
Receipt question_receipt(int32_t number);

void question_listen(void);
void question_recorded(void);
void question_reply(const char* text, int32_t number);
bool question_retry(void);
void question_recording_failed(const char* error);
void question_set_connected(bool connected);
void question_cancel_timers(void);

// From the phone.
void question_ready(bool is_ios);
void question_clear(void);
void question_send_failed(int32_t turn);
void question_transcript(int32_t turn, const char* text);
void question_status(int32_t turn, State status, const char* emoji);
void question_read(int32_t turn);
void question_reaction(int32_t turn, int32_t number, const char* emoji, bool live);
void question_error(int32_t turn, const char* error);
bool question_latest(int32_t turn, bool mine, const char* text, int32_t number, time_t sent,
                     bool edit);
