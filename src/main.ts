import '@fontsource/ibm-plex-sans-kr/400.css';
import '@fontsource/ibm-plex-sans-kr/500.css';
import '@fontsource/ibm-plex-sans-kr/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import { startRouter } from './router';
import { audio } from './core/audio';

const app = document.getElementById('app');
if (!app) throw new Error('#app not found');
startRouter(app);

const soundBtn = document.getElementById('sound-toggle');
if (soundBtn) {
  const sync = (on: boolean): void => {
    soundBtn.setAttribute('aria-pressed', String(on));
    const label = on ? '사운드 끄기' : '사운드 켜기';
    soundBtn.setAttribute('aria-label', label);
    soundBtn.setAttribute('title', label);
  };
  sync(audio.isOn());
  audio.onChange(sync);
  soundBtn.addEventListener('click', () => audio.toggle());
  audio.init();
}
