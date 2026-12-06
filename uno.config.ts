import { defineConfig, presetWind3 } from 'unocss';

// presetWind3 is the current name for the legacy presetUno.
export default defineConfig({
  content: {
    filesystem: ['components/**/*.{ts,tsx}', 'entrypoints/**/*.{ts,tsx}'],
  },
  presets: [presetWind3()],
});
