import express from 'express';
import mongoose from 'mongoose';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { isInternalOrAbove, isStaffOrAbove } from '../middlewares/roleCheck.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  listDeleteRequestsQuerySchema,
  approveDeleteRequestSchema,
  rejectDeleteRequestSchema
} from '../validators/deleteRequest.validator.js';
import ApiError from '../utils/ApiError.js';
import DeleteRequest from '../models/deleteRequest.model.js';
import {
  listDeleteRequests,
  listMyDeleteRequests,
  approveDeleteRequest,
  rejectDeleteRequest
} from '../controllers/deleteRequest.controller.js';

const router = express.Router();

const SUPER_ADMIN_ONLY_RESOURCES = ['staff', 'branch', 'account'];

// The resource a delete request targets is only known once the request is
// loaded, so resolve it here and delegate to requirePermission(resource, 'delete').
// Sensitive resources (staff/branch/account) are super-admin only. Unknown or
// malformed ids fall through so the controller produces its usual 404.
const requireDeletePermissionForRequest = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return next();
    const deleteRequest = await DeleteRequest.findById(req.params.id)
      .select('resource')
      .lean();
    if (!deleteRequest) return next();
    if (
      SUPER_ADMIN_ONLY_RESOURCES.includes(deleteRequest.resource) &&
      req.user?.role !== 'super-admin'
    ) {
      throw new ApiError(
        403,
        `Only a super-admin can approve deletion of a ${deleteRequest.resource} record`
      );
    }
    return requirePermission(deleteRequest.resource, 'delete')(req, res, next);
  } catch (err) {
    return next(err);
  }
};

router.use(verifyJWT);

// Staff: view own requests
router.get('/mine', isStaffOrAbove, validate(listDeleteRequestsQuerySchema), listMyDeleteRequests);

// Internal + super-admin: view all pending requests
router.get('/', isInternalOrAbove, validate(listDeleteRequestsQuerySchema), listDeleteRequests);

// Internal + super-admin: approve or reject. Approval additionally requires
// the delete permission on the requested resource (enforced in the controller
// as well, including the self-approval ban).
router.post('/:id/approve', isInternalOrAbove, validate(approveDeleteRequestSchema), requireDeletePermissionForRequest, approveDeleteRequest);
router.post('/:id/reject', isInternalOrAbove, validate(rejectDeleteRequestSchema), rejectDeleteRequest);

export default router;
