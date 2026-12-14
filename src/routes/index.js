import express from 'express';
import authRoutes from './auth.routes.js';
import bookingRoutes from './booking.routes.js';
import driverRoutes from './driver.routes.js';
import customerRoutes from './customer.routes.js';
import vehicleRoutes from './vehicle.routes.js';
import staffRoutes from './staff.routes.js';
import routeRoutes from './route.routes.js';
import auditRoutes from './audit.routes.js';
import paymentRoutes from './payment.routes.js';
import documentRoutes from './document.routes.js';
import trackingRoutes from './tracking.routes.js';
import notificationRoutes from './notification.routes.js';
import exportRoutes from './export.routes.js';
import roleTemplateRoutes from './roleTemplate.routes.js';
import permissionRoutes from './permission.routes.js';
import masterDataRoutes from './masterData.routes.js';
import accountRoutes from './account.routes.js';
import organizationRoutes from './organization.routes.js';
import branchRoutes from './branch.routes.js';
import cityRoutes from './city.routes.js';
import ewayBillRoutes from './ewayBill.routes.js';
import marketRateRoutes from './marketRate.routes.js';
import vehicleRateRoutes from './vehicleRate.routes.js';
import rateEstimateRoutes from './rateEstimate.routes.js';
import agentContactRoutes from './agentContact.routes.js';
import supportTicketRoutes from './supportTicket.routes.js';
import chatRoutes from './chat.routes.js';
import walletRoutes from './wallet.routes.js';
import supplierRoutes from './supplier.routes.js';
import supplierPaymentRoutes from './supplierPayment.routes.js';
import deleteRequestRoutes from './deleteRequest.routes.js';
import freighttigerRoutes from './freighttiger.routes.js';

const router = express.Router();

// Health check route
router.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Cloudtruck API is running',
    timestamp: new Date().toISOString()
  });
});

// API routes
router.use('/auth', authRoutes);
router.use('/bookings', bookingRoutes);
router.use('/drivers', driverRoutes);
router.use('/customers', customerRoutes);
router.use('/vehicles', vehicleRoutes);
router.use('/staff', staffRoutes);
router.use('/routes', routeRoutes);
router.use('/audit', auditRoutes);
router.use('/payments', paymentRoutes);
router.use('/documents', documentRoutes);
router.use('/tracking', trackingRoutes);
router.use('/notifications', notificationRoutes);
router.use('/exports', exportRoutes);
router.use('/role-templates', roleTemplateRoutes);
router.use('/permissions', permissionRoutes);
router.use('/master-data', masterDataRoutes);
router.use('/accounts', accountRoutes);
router.use('/organization', organizationRoutes);
router.use('/branches', branchRoutes);
router.use('/cities', cityRoutes);
router.use('/eway-bills', ewayBillRoutes);
router.use('/market-rates', marketRateRoutes);
router.use('/vehicle-rates', vehicleRateRoutes);
router.use('/rate-estimates', rateEstimateRoutes);
router.use('/agent-contacts', agentContactRoutes);
router.use('/support-tickets', supportTicketRoutes);
router.use('/chats', chatRoutes);
router.use('/wallet', walletRoutes);
router.use('/suppliers', supplierRoutes);
router.use('/supplier-payments', supplierPaymentRoutes);
router.use('/delete-requests', deleteRequestRoutes);
router.use('/webhooks/ft', freighttigerRoutes);

// 404 handler for undefined routes
router.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`
  });
});

export default router;
