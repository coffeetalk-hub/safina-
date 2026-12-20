-- AlterTable
ALTER TABLE "User" ADD COLUMN     "photoKey" TEXT;

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "emergencyContactName" TEXT,
ADD COLUMN     "emergencyContactPhone" TEXT;
