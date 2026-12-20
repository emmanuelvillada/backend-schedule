-- Citas de clientes sin cuenta (agendadas a mano por el negocio).
ALTER TABLE "Appointment" ALTER COLUMN "clientId" DROP NOT NULL;
ALTER TABLE "Appointment" ADD COLUMN "guestName" TEXT;
ALTER TABLE "Appointment" ADD COLUMN "guestPhone" TEXT;

-- Tiempo bloqueado de trabajadores (almuerzo, permisos, vacaciones).
CREATE TABLE "EmployeeTimeOff" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeTimeOff_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmployeeTimeOff_employeeId_startTime_idx" ON "EmployeeTimeOff"("employeeId", "startTime");

ALTER TABLE "EmployeeTimeOff" ADD CONSTRAINT "EmployeeTimeOff_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
