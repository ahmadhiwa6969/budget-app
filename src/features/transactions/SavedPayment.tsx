import React from 'react';
import { Text } from 'react-native';
import { formatMoney } from '../../domain/money';
import type { SavedRow } from './entrySave';
import { dateLabel, formatRate } from './format';
import { Card, formStyles, FormRow } from './parts';
import { categoryName, type QuickAddData } from './useQuickAddDefaults';

const LEFT = {
  favourite: ' Only the favourite is left to save.',
  photo: ' Only the photo is left to add.',
  both: ' Only the photo and the favourite are left to save.',
  nothing: '',
};

/** In place of the form's fields while only its extras are left to save: a change made here would be lost. */
export function SavedPayment({ payment, data, left }: { payment: SavedRow; data: QuickAddData; left: keyof typeof LEFT }) {
  const account = data.accounts.find((a) => a.id === payment.accountId);
  const category = data.categories.find((c) => c.id === payment.categoryId);
  const payee = data.payees.find((p) => p.id === payment.payeeId);
  const currency = account?.currency ?? 'IQD';
  return (
    <>
      <Text style={formStyles.caption}>{`The payment is saved.${LEFT[left]}`}</Text>
      <Card>
        <FormRow label="Amount" value={formatMoney(Math.abs(payment.amount), currency)} />
        {payee ? <FormRow label="Payee" value={payee.name} /> : null}
        <FormRow label="Category" value={category ? categoryName(category) : 'None'} />
        <FormRow label={payment.amount < 0 ? 'From' : 'To'} value={account?.name ?? ''} />
        {currency !== 'IQD' ? <FormRow label="Rate" value={`1 ${currency} = ${formatRate(payment.rateMilli)} IQD`} /> : null}
        <FormRow label="Date" value={[dateLabel(payment.date), payment.time].filter(Boolean).join(' · ')} />
        {payment.name ? <FormRow label="Note" value={payment.name} /> : null}
      </Card>
    </>
  );
}
