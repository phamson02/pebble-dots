#pragma once

#include <pebble.h>

// Shared with watch/bridge.js.
typedef enum {
  StateIdle = 0,
  StateSending = 1,
  StateSent = 2,
  StateTyping = 3,
  StatePolling = 4,
  StateFollowup = 5,
  StateFailed = 6,
  StateTranscribing = 7,
} State;

typedef enum {
  HistorySetup = -2,
  HistoryFailed = -1,
  HistoryEnd = 0,
  HistoryMore = 1,
} HistoryStatus;

typedef enum { ReceiptNone, ReceiptSending, ReceiptSent, ReceiptRead } Receipt;
