import { expect } from 'chai';
import sinon from 'sinon';
import PDFDocument from 'pdfkit';
import PDFService from '../src/services/pdf.service.js';

const GST = '27XYZPQ5678R1Z5'; // chars 3-12 = XYZPQ5678R
const DERIVED = 'XYZPQ5678R';
const SAVED = 'ABCDE1234F';

// Every string the PDF draws, so the test checks what is printed.
const printedText = async (render) => {
  const spy = sinon.spy(PDFDocument.prototype, 'text');
  try {
    await render();
    return spy.args.map((args) => String(args[0]));
  } finally {
    spy.restore();
  }
};

const panLines = (texts) => texts.filter((t) => /^PAN\b/.test(t));

const booking = (customer = {}) => ({
  _id: '64b000000000000000000001',
  bookingId: 'BK-PAN-1',
  invoiceParty: 'consignor',
  customer: { companyName: 'Acme', gst: GST, ...customer },
  pickup: {
    address: '1 Road', city: 'Pune', state: 'Maharashtra', pincode: '411001',
    contactPerson: { name: 'Pickup', gstNumber: GST },
  },
  drop: {
    address: '2 Road', city: 'Delhi', state: 'Delhi', pincode: '110001',
    contactPerson: { name: 'Drop', gstNumber: GST },
  },
});

const summary = { payable: 1000, totalPaid: 0, balance: 1000, paymentStatus: 'unpaid', payments: [] };

describe('PDF PAN printing', function () {
  it('booking invoice: GSTIN with no saved PAN prints no derived PAN', async function () {
    const texts = await printedText(() => PDFService.generateBookingInvoice(booking(), summary, {}));
    // The GSTIN line itself contains the derived characters, so only PAN lines are checked.
    expect(panLines(texts)).to.deep.equal([]);
  });

  it('booking invoice: saved customer PAN is printed', async function () {
    const texts = await printedText(() =>
      PDFService.generateBookingInvoice(booking({ pan: SAVED }), summary, {})
    );
    expect(texts).to.include(`PAN - ${SAVED}`);
  });

  it('loading memo: GSTIN with no saved PAN prints no derived PAN', async function () {
    const texts = await printedText(() => PDFService.generateLoadingMemo(booking(), {}));
    expect(panLines(texts)).to.not.be.empty;
    expect(panLines(texts).every((line) => line === 'PAN: N/A')).to.be.true;
  });

  it('loading memo: saved customer PAN is printed', async function () {
    const texts = await printedText(() => PDFService.generateLoadingMemo(booking({ pan: SAVED }), {}));
    expect(texts).to.include(`PAN: ${SAVED}`);
  });
});
