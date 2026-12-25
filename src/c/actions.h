#pragma once

#include "chat.h"
#include "render.h"

typedef struct {
  const char* (*text)(int32_t number);
  ReadAloud read_aloud;
} MessageActions;

bool actions_found(const Message* message);
void actions_open(const Message* message, MessageActions actions);
