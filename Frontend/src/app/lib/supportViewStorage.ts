// Side-effect module: main.tsx imports it FIRST, before the Supabase client exists (lib/supportView.ts).
import { installSupportViewStorage } from './supportView';

installSupportViewStorage();
