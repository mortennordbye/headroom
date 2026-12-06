// The icon per canonical category. Kept out of src/lib/categories.ts so the
// pure category code (bundled for the server's monthly work) does not pull in
// lucide-react and React.
import {
  ShoppingCart, Utensils, Car, HeartPulse, Scissors, Clapperboard, ShoppingBag,
  Zap, Repeat, Home, Plane, Umbrella, ArrowLeftRight, TrendingUp, Circle, type LucideIcon,
} from 'lucide-react';
import type { CategoryKey } from '../lib/categories';

export const CATEGORY_ICONS: Record<CategoryKey, LucideIcon> = {
  groceries: ShoppingCart,
  dining: Utensils,
  transport: Car,
  travel: Plane,
  health: HeartPulse,
  personalcare: Scissors,
  entertainment: Clapperboard,
  shopping: ShoppingBag,
  utilities: Zap,
  subscriptions: Repeat,
  insurance: Umbrella,
  housing: Home,
  transfers: ArrowLeftRight,
  income: TrendingUp,
  other: Circle,
};
