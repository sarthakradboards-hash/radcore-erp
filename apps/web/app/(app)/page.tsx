import { Launcher } from './launcher.tsx';

// The shell's <main> wraps every screen, so a screen starts at its heading. Home is the module launcher (RAD-176).
export default function Home() {
  return <Launcher />;
}
