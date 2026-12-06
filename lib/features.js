// Single source of truth (server side) for the feature keys an admin can grant.
// Keep in sync with PLUS_FEATURES in public/index.html (that list only adds names/descriptions for the UI).
const PLUS_FEATURE_KEYS = [
  'plus_themes', 'plus_timer', 'plus_clock', 'plus_tasks', 'plus_notepad',
  'plus_stats', 'plus_sounds', 'plus_music', 'plus_extras'
];

module.exports = { PLUS_FEATURE_KEYS };
