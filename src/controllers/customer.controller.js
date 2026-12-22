import CustomerService from '../services/customer.service.js';
import { mapBooking } from './booking.controller.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import { maskHolderName } from '../utils/pan.js';

// Helper: normalize customer document to frontend shape
const mapCustomer = (cust) => {
  const c = cust.toObject ? cust.toObject() : cust;
  return {
    _id: c._id,
    userId: c.user?._id || c.user,
    companyName: c.companyName,
    companyType: c.companyType,
    gstNumber: c.gst,
    contactPerson: c.contactPerson,
    phone: c.user?.phone || c.contactPerson?.phone,
    email: c.user?.email || c.contactPerson?.email,
    address: c.address,
    billingAddress: c.billingAddress,
    paymentTerms: c.paymentTerms,
    creditLimit: c.creditLimit ? {
      amount: c.creditLimit.amount,
      currency: c.creditLimit.currency,
      utilized: c.creditLimit.utilized,
      availableCredit: (c.creditLimit.amount || 0) - (c.creditLimit.utilized || 0)
    } : undefined,
    rating: c.rating,
    bankDetails: c.bankDetails || [],
    kycStatus: c.isVerified ? 'verified' : 'pending',
    status: c.isDeleted ? 'inactive' : 'active',
    totalBookings: c.businessMetrics?.totalBookings || 0,
    lastBookingDate: c.updatedAt, // Using updatedAt as a fallback for lastBookingDate
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    // Extended profile fields
    pan: c.pan,
    panVerified: Boolean(c.panVerification?.pan),
    panHolderName: maskHolderName(c.panVerification?.holderName),
    transporter: c.transporter,
    customerType: c.customerType,
    podType: c.podType,
    customerAdmin: c.customerAdmin,
    materialType: c.materialType,
    customerCode: c.customerCode,
    locations: c.locations || [],
    charges: c.charges || [],
    comments: c.comments || []
  };
};

/**
 * Create Customer Profile
 * POST /api/v1/customers
 */
export const createCustomer = asyncHandler(async (req, res) => {
  const customerData = req.body;
  const actorUserId = req.user._id;

  const targetUserId = req.user.role === 'customer'
    ? req.user._id
    : (customerData.userId || null);

  const customer = await CustomerService.createCustomer(customerData, {
    actorUserId,
    targetUserId
  });

  return res.status(201).json(
    new ApiResponse(201, mapCustomer(customer), 'Customer profile created successfully')
  );
});

/**
 * Get Customer by ID
 * GET /api/v1/customers/:id
 */
export const getCustomerById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const customer = await CustomerService.getCustomerById(id);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Customer fetched successfully')
  );
});

/**
 * Get All Customers
 * GET /api/v1/customers
 */
export const getAllCustomers = asyncHandler(async (req, res) => {
  const {
    isVerified,
    city,
    state,
    paymentTerms,
    minCreditLimit,
    accountManager,
    search,
    page,
    limit,
    sort
  } = req.query;

  const filters = {
    isVerified: isVerified === 'true' ? true : isVerified === 'false' ? false : undefined,
    city,
    state,
    paymentTerms,
    minCreditLimit: minCreditLimit ? parseFloat(minCreditLimit) : undefined,
    accountManager,
    search
  };

  const pagination = { page, limit, sort };

  const result = await CustomerService.getCustomers(filters, pagination);

  return res.status(200).json(
    new ApiResponse(200, {
      customers: result.data.map(mapCustomer),
      pagination: {
        currentPage: result.pagination.page,
        totalPages: result.pagination.pages,
        totalItems: result.pagination.total,
        itemsPerPage: result.pagination.limit
      }
    }, 'Customers fetched successfully')
  );
});

/**
 * Update Customer Profile
 * PATCH /api/v1/customers/:id
 */
export const updateCustomer = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;
  const userId = req.user._id;

  const customer = await CustomerService.updateCustomer(id, updateData, userId);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Customer updated successfully')
  );
});

/**
 * Update Credit Limit
 * PATCH /api/v1/customers/:id/credit-limit
 */
export const updateCreditLimit = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { creditLimit } = req.body;
  const updatedBy = req.user._id;

  const customer = await CustomerService.updateCreditLimit(id, creditLimit, updatedBy);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Credit limit updated successfully')
  );
});

/**
 * Verify Customer
 * POST /api/v1/customers/:id/verify
 */
export const verifyCustomer = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const verifiedBy = req.user._id;

  const customer = await CustomerService.verifyCustomer(id, verifiedBy);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Customer verified successfully')
  );
});

/**
 * Assign Account Manager
 * POST /api/v1/customers/:id/assign-manager
 */
export const assignAccountManager = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { staffId } = req.body;
  const assignedBy = req.user._id;

  const customer = await CustomerService.assignAccountManager(id, staffId, assignedBy);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Account manager assigned successfully')
  );
});

/**
 * Get Customer Dashboard Stats
 * GET /api/v1/customers/:id/dashboard
 */
export const getDashboardStats = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const stats = await CustomerService.getDashboardStats(id);

  return res.status(200).json(
    new ApiResponse(200, stats, 'Dashboard stats fetched successfully')
  );
});

/**
 * Get My Dashboard (Customer)
 * GET /api/v1/customers/my-dashboard
 */
export const getMyDashboard = asyncHandler(async (req, res) => {
  const customer = await CustomerService.getCustomerById(req.user._id);

  const stats = await CustomerService.getDashboardStats(customer._id);

  return res.status(200).json(
    new ApiResponse(200, stats, 'Dashboard stats fetched successfully')
  );
});

/**
 * Get Customer Booking History
 * GET /api/v1/customers/:id/bookings
 */
export const getBookingHistory = asyncHandler(async (req, res) => {
  const targetCustomerId = req.user.role === 'customer' ? req.user._id : req.params.id;
  const customer = await CustomerService.getCustomerById(targetCustomerId);
  const { status, startDate, endDate, page, limit, sort } = req.query;

  const filters = {
    status: status ? status.split(',') : undefined,
    startDate,
    endDate
  };

  const pagination = { page, limit, sort };

  const result = await CustomerService.getBookingHistory(customer._id, filters, pagination);

  const docs = result.data || [];
  const p = result.pagination || {};
  const bookings = docs.map(mapBooking);

  const paginationRes = {
    currentPage: p.page || 1,
    totalPages: p.pages || 1,
    totalItems: p.total || (p.totalDocs || 0),
    itemsPerPage: p.limit || 20
  };

  return res.status(200).json(
    new ApiResponse(200, { bookings, pagination: paginationRes }, 'Booking history fetched successfully')
  );
});

/**
 * Get My Booking History (Customer)
 * GET /api/v1/customers/my-bookings
 */
export const getMyBookingHistory = asyncHandler(async (req, res) => {
  const customer = await CustomerService.getCustomerById(req.user._id);
  const { status, truckType, podPending, startDate, endDate, page, limit, sort } = req.query;

  const filters = {
    status: status ? status.split(',') : undefined,
    truckType: truckType ? truckType.split(',') : undefined,
    podPending: podPending === 'true' ? true : podPending === 'false' ? false : undefined,
    startDate,
    endDate
  };

  const pagination = { page, limit, sort };

  const result = await CustomerService.getBookingHistory(customer._id, filters, pagination);

  const docs = result.data || [];
  const p = result.pagination || {};
  const bookings = docs.map(mapBooking);

  const paginationRes = {
    currentPage: p.page || 1,
    totalPages: p.pages || 1,
    totalItems: p.total || (p.totalDocs || 0),
    itemsPerPage: p.limit || 20
  };

  return res.status(200).json(
    new ApiResponse(200, { bookings, pagination: paginationRes }, 'Booking history fetched successfully')
  );
});

/**
 * Get My Bank Accounts
 * GET /api/v1/customers/my-bank-accounts
 */
export const getMyBankAccounts = asyncHandler(async (req, res) => {
  const bankAccounts = await CustomerService.getBankAccounts(req.user._id);
  return res.status(200).json(
    new ApiResponse(200, bankAccounts, 'Bank accounts fetched successfully')
  );
});

/**
 * Add Bank Account
 * POST /api/v1/customers/my-bank-accounts
 */
export const addBankAccount = asyncHandler(async (req, res) => {
  const account = await CustomerService.addBankAccount(req.user._id, req.body);
  return res.status(201).json(
    new ApiResponse(201, account, 'Bank account added successfully')
  );
});

/**
 * Update Bank Account
 * PATCH /api/v1/customers/my-bank-accounts/:accountId
 */
export const updateBankAccount = asyncHandler(async (req, res) => {
  const account = await CustomerService.updateBankAccount(req.user._id, req.params.accountId, req.body);
  return res.status(200).json(
    new ApiResponse(200, account, 'Bank account updated successfully')
  );
});

/**
 * Remove Bank Account
 * DELETE /api/v1/customers/my-bank-accounts/:accountId
 */
export const removeBankAccount = asyncHandler(async (req, res) => {
  const result = await CustomerService.removeBankAccount(req.user._id, req.params.accountId);
  return res.status(200).json(
    new ApiResponse(200, result, 'Bank account removed successfully')
  );
});

/**
 * Set Primary Bank Account
 * PATCH /api/v1/customers/my-bank-accounts/:accountId/primary
 */
export const setPrimaryBankAccount = asyncHandler(async (req, res) => {
  const account = await CustomerService.setPrimaryBankAccount(req.user._id, req.params.accountId);
  return res.status(200).json(
    new ApiResponse(200, account, 'Primary bank account set successfully')
  );
});

/**
 * Delete Customer
 * DELETE /api/v1/customers/:id
 */
export const deleteCustomer = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const deletedBy = req.user._id;

  const customer = await CustomerService.deleteCustomer(id, deletedBy);

  return res.status(200).json(
    new ApiResponse(200, customer, 'Customer deleted successfully')
  );
});

/**
 * Get My Profile (Customer)
 * GET /api/v1/customers/my-profile
 */
export const getMyProfile = asyncHandler(async (req, res) => {
  const customerId = req.user._id;

  const customer = await CustomerService.getCustomerById(customerId);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Profile fetched successfully')
  );
});

/**
 * Update My GST Number (Customer)
 * PATCH /api/v1/customers/my-gst
 */
export const updateMyGst = asyncHandler(async (req, res) => {
  const customerId = req.user._id;
  const { gstNumber } = req.body;

  const customer = await CustomerService.updateCustomer(customerId, { gstNumber }, req.user._id);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'GST number updated successfully')
  );
});

/**
 * Verify My PAN (Customer)
 * POST /api/v1/customers/my-pan/verify
 */
export const verifyMyPan = asyncHandler(async (req, res) => {
  const customer = await CustomerService.verifyMyPan(req.user._id, req.body.pan);

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'PAN verified successfully')
  );
});

/**
 * Add Location
 * POST /api/v1/customers/:id/locations
 */
export const addLocation = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const customer = await CustomerService.getCustomerById(id);

  customer.locations.push(req.body);
  await customer.save();

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Location added successfully')
  );
});

/**
 * Remove Location
 * DELETE /api/v1/customers/:id/locations/:locId
 */
export const removeLocation = asyncHandler(async (req, res) => {
  const { id, locId } = req.params;
  const customer = await CustomerService.getCustomerById(id);

  customer.locations.pull(locId);
  await customer.save();

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Location removed successfully')
  );
});

// ── Customer self-service location (address book) ─────────────────────────────

/**
 * GET /api/v1/customers/my-locations
 */
export const getMyLocations = asyncHandler(async (req, res) => {
  const customer = await CustomerService.getCustomerById(req.user._id);
  return res.status(200).json(
    new ApiResponse(200, customer.locations || [], 'Locations fetched successfully')
  );
});

/**
 * POST /api/v1/customers/my-locations
 * Body: { locationName, address, pincode, loadingPoint?, source?, supervisor? }
 */
export const addMyLocation = asyncHandler(async (req, res) => {
  const customer = await CustomerService.getCustomerById(req.user._id);
  customer.locations.push(req.body);
  await customer.save();
  return res.status(201).json(
    new ApiResponse(201, customer.locations, 'Location added successfully')
  );
});

/**
 * DELETE /api/v1/customers/my-locations/:locId
 */
export const removeMyLocation = asyncHandler(async (req, res) => {
  const customer = await CustomerService.getCustomerById(req.user._id);
  customer.locations.pull(req.params.locId);
  await customer.save();
  return res.status(200).json(
    new ApiResponse(200, customer.locations, 'Location removed successfully')
  );
});

/**
 * Add Charge
 * POST /api/v1/customers/:id/charges
 */
export const addCharge = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { type, amount, remarks, chargeType } = req.body;
  const customer = await CustomerService.getCustomerById(id);

  customer.charges.push({ type, amount, remarks, chargeType });
  await customer.save();

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Charge added successfully')
  );
});

/**
 * Remove Charge
 * DELETE /api/v1/customers/:id/charges/:chargeId
 */
export const removeCharge = asyncHandler(async (req, res) => {
  const { id, chargeId } = req.params;
  const customer = await CustomerService.getCustomerById(id);

  customer.charges.pull(chargeId);
  await customer.save();

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Charge removed successfully')
  );
});

/**
 * Add Comment
 * POST /api/v1/customers/:id/comments
 */
export const addComment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { topic, comment } = req.body;
  const createdBy = req.user.name || req.user.email;
  const customer = await CustomerService.getCustomerById(id);

  customer.comments.push({ topic, comment, createdBy });
  await customer.save();

  return res.status(200).json(
    new ApiResponse(200, mapCustomer(customer), 'Comment added successfully')
  );
});

/**
 * Get Comments
 * GET /api/v1/customers/:id/comments
 */
export const getComments = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const customer = await CustomerService.getCustomerById(id);

  const comments = (customer.comments || []).slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  return res.status(200).json(
    new ApiResponse(200, comments, 'Comments fetched successfully')
  );
});

/**
 * Get Official CloudTruck Deposit Bank Details (from Organization Settings / Invoice Template)
 * GET /api/v1/customers/deposit-bank-details
 */
export const getDepositBankDetails = asyncHandler(async (req, res) => {
  const OrganizationSettings = (await import('../models/organizationSettings.model.js')).default;
  const settings = await OrganizationSettings.getInstance();
  const bank = settings.bank || {};
  const addr = settings.companyAddress || {};

  const details = {
    accountName: bank.accountName || settings.companyName || 'CLOUD TRUCK PVT LTD',
    bankName: bank.name || 'ICICI Bank',
    accountNumber: bank.accountNo || '771305000395',
    ifsc: bank.ifsc || 'ICIC0004611',
    branch: bank.branch ? `${bank.branch}, Ahmedabad` : 'Motera Road, Ahmedabad',
    accountType: 'Current Account',
    address: [
      addr.street,
      addr.city && addr.state ? `${addr.city}, ${addr.state} - ${addr.pincode || ''}` : addr.city,
      addr.country || 'India'
    ].filter(Boolean).join(', ') || 'Shop N F3 B-A Takshashila, Orient, Naroda Rd, Nikol, Ahmedabad, Gujarat - 380049',
    gstin: settings.gstNumber || '24AANCC5682Q1ZU',
    pan: settings.panNumber || 'AANCC5682Q',
    cin: settings.cinNumber || 'U52290GJ2026PTC173772',
    supportPhone: settings.contactDetails?.phone || '+91 91655 96666',
    supportEmail: settings.contactDetails?.email || 'supply@cloudtruck.in'
  };

  return res.status(200).json(
    new ApiResponse(200, details, 'Official deposit bank details fetched successfully')
  );
});
