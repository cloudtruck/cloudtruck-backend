import { expect } from 'chai';
import { mapSupplier } from '../src/controllers/supplier.controller.js';

describe('mapSupplier - bank account number exposure', function () {
  const supplier = {
    displayName: 'Test Fleet',
    phone: '918459727003',
    bankDetails: {
      accountNumber: '123456789012',
      ifscCode: 'HDFC0001234',
      accountHolderName: 'Test Fleet',
      bankName: 'HDFC',
    },
  };

  it('masks the account number to the last 4 digits by default', function () {
    expect(mapSupplier(supplier).bankDetails.accountNumber).to.equal('****9012');
  });

  it('still masks when used as an array.map callback (index passed as 2nd arg)', function () {
    const [mapped] = [supplier].map(mapSupplier);
    expect(mapped.bankDetails.accountNumber).to.equal('****9012');
  });

  it('returns the full account number only when explicitly requested', function () {
    const mapped = mapSupplier(supplier, { includeFullAccountNumber: true });
    expect(mapped.bankDetails.accountNumber).to.equal('123456789012');
  });

  it('returns null account number when none is stored, in both modes', function () {
    const noAccount = { ...supplier, bankDetails: { ...supplier.bankDetails, accountNumber: undefined } };
    expect(mapSupplier(noAccount).bankDetails.accountNumber).to.equal(null);
    expect(mapSupplier(noAccount, { includeFullAccountNumber: true }).bankDetails.accountNumber).to.equal(null);
  });
});
