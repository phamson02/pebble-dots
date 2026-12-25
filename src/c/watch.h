#pragma once

#include <pebble.h>

// What the SDK can't say about each watch. Screen size, shape, color, speaker and touch come from
// the SDK's own PBL_ defines. See "Adding a watch" in ARCHITECTURE.md.
//
// AUDIO_BUFFER_SIZE    Your voice until the phone is ready, or a reply until the speaker plays it.
//                      8000 bytes hold a second. Reading aloud needs 16384.
// QUESTION_SIZE        The longest question, which also sets the size of the phone's packets.
// TEXT_SIZE            The longest reply. Keep both in step with watch/limits.js on the phone.
// MAX_MESSAGES         The oldest messages go when there are more, or when memory runs out.
// HINT_Y, HINT_BOTTOM  "Back to cancel" at the top, and where the chat starts below it.
//
// A rectangular watch draws a Listening bar, and voice.c draws the same bar until it has slid in:
// LISTENING_HEIGHT, LISTENING_FONT, LISTENING_TEXT_X, LISTENING_TEXT_LIFT
//
// A round watch draws a Listening dome, and voice.c wraps a band around it:
// DOME_HEIGHT, DOME_RADIUS
//
// The bar and the dome belong to the firmware. Its mic_banner.h and mic_banner.c have their sizes.

#if defined(PBL_PLATFORM_EMERY)  // Pebble Time 2

#define AUDIO_BUFFER_SIZE 32768
#define QUESTION_SIZE 4096
#define TEXT_SIZE 9101
#define MAX_MESSAGES 80
#define HINT_Y -1
#define HINT_BOTTOM 26
#define LISTENING_HEIGHT 38
#define LISTENING_FONT FONT_KEY_GOTHIC_28_BOLD
#define LISTENING_TEXT_X 43
#define LISTENING_TEXT_LIFT 2

#elif defined(PBL_PLATFORM_GABBRO)  // Pebble Round 2

#define AUDIO_BUFFER_SIZE 32768
#define QUESTION_SIZE 4096
#define TEXT_SIZE 9101
#define MAX_MESSAGES 80
#define HINT_Y 9
#define HINT_BOTTOM 31
#define DOME_HEIGHT 36
#define DOME_RADIUS 82

#elif defined(PBL_PLATFORM_FLINT)  // Pebble 2 Duo

#define AUDIO_BUFFER_SIZE 16384
#define QUESTION_SIZE 2048
#define TEXT_SIZE 3072
#define MAX_MESSAGES 40
#define HINT_Y -1
#define HINT_BOTTOM 26
#define LISTENING_HEIGHT 30
#define LISTENING_FONT FONT_KEY_GOTHIC_24_BOLD
#define LISTENING_TEXT_X 37
#define LISTENING_TEXT_LIFT 1

#else
#error "Describe this watch in watch.h"
#endif
