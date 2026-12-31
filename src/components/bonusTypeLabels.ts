import type { BonusType } from '../context/FinanceContext';
import type { Translations } from '../i18n/translations';

/** The bonus types in the order the pickers list them. */
export const BONUS_TYPE_ORDER: readonly BonusType[] = ['annual', 'performance', 'signing', 'certification', 'holiday_pay', 'profit_share', 'commission', 'other'];

/** Each bonus type's label in the user's language. */
export function bonusTypeLabels(s: Translations['salary']): Record<BonusType, string> {
  return {
    annual: s.bonusTypeAnnual,
    performance: s.bonusTypePerformance,
    signing: s.bonusTypeSigning,
    certification: s.bonusTypeCertification,
    holiday_pay: s.bonusTypeHolidayPay,
    profit_share: s.bonusTypeProfitShare,
    commission: s.bonusTypeCommission,
    other: s.bonusTypeOther,
  };
}
