#include "actions.h"

#include "card.h"
#include "reader.h"
#include "sound.h"
#include "theme.h"
#include "volume.h"

#define MAX_CHOICES 10

static MessageActions s_actions;

static int32_t prv_option_number(const ActionMenuItem* item) {
  return (int32_t)(intptr_t)action_menu_item_get_action_data(item);
}

static void prv_read_option(ActionMenu* menu, const ActionMenuItem* item, void* context) {
  s_actions.read_aloud(prv_option_number(item));
}

static void prv_full_option(ActionMenu* menu, const ActionMenuItem* item, void* context) {
  const char* text = s_actions.text(prv_option_number(item));
  Window* reader = text ? reader_create(text, render_font(true)) : NULL;
  if (reader) action_menu_set_result_window(menu, reader);
}

static void prv_choice_option(ActionMenu* menu, const ActionMenuItem* item, void* context) {
  s_actions.choose(action_menu_item_get_label(item), prv_option_number(item));
}

static void prv_volume_option(ActionMenu* menu, const ActionMenuItem* item, void* context) {
  action_menu_set_result_window(menu, volume_create(theme_color()));
}

static void prv_options_closed(ActionMenu* menu, const ActionMenuItem* item, void* context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  free(context);
}

void actions_open(const Message* message, bool allow_choice, MessageActions actions) {
  s_actions = actions;
  void* number = (void*)(intptr_t)message->number;
  ActionMenuLevel* options = action_menu_level_create(4 + MAX_CHOICES);
  const char* found = allow_choice ? strchr(message->text, CHOICE) : NULL;
  char* choices = found ? malloc(strlen(found) + 1) : NULL;
  static char volume[16];

  if (sound_playing()) {
    action_menu_level_add_action(options, "Stop reading", prv_read_option, NULL);
  }
  if (choices) strcpy(choices, found);
  for (char* next = choices; next;) {
    char* choice = next + 1;
    next = strchr(choice, CHOICE);
    if (next) *next = '\0';
    action_menu_level_add_action(options, choice, prv_choice_option, number);
  }
  action_menu_level_add_action(options, "Read aloud", prv_read_option, number);
  if (message->cut) {
    action_menu_level_add_action(options, "Show in full", prv_full_option, number);
  }
  snprintf(volume, sizeof(volume), "Volume: %d%%", sound_volume());
  action_menu_level_add_action(options, volume, prv_volume_option, NULL);
  action_menu_open(&(ActionMenuConfig){
      .root_level = options,
      .context = choices,
      .colors = {.background = theme_color(), .foreground = GColorBlack},
      .align = ActionMenuAlignCenter,
      .did_close = prv_options_closed,
  });
}
