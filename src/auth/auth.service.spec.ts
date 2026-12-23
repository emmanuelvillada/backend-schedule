import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { BillingService } from '../billing/billing.service';
import { BusinessInfoDto } from './dto/business-info.dto';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: { findUnique: jest.Mock; update: jest.Mock };
    business: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  let jwt: { sign: jest.Mock };

  const businessDto: BusinessInfoDto = {
    name: 'Barbería Nueva',
    description: 'Cortes y barba',
    category: 'BARBERIA',
    address: 'Calle 10 #43-20, El Poblado, Medellín',
    latitude: 6.2,
    longitude: -75.5,
  };

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        update: jest
          .fn()
          .mockImplementation(({ where, data }) =>
            Promise.resolve({ id: where.id, email: 'ana@test.com', ...data }),
          ),
      },
      business: { create: jest.fn().mockResolvedValue({ id: 'b1' }) },
      $transaction: jest.fn(),
    };
    // La transacción interactiva recibe el mismo mock como `tx`.
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    jwt = { sign: jest.fn().mockReturnValue('nuevo-token') };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        { provide: MailService, useValue: {} },
        {
          provide: BillingService,
          useValue: {
            notifyNewBusiness: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('becomeBusinessOwner', () => {
    it('crea el negocio, cambia el rol a dueño y firma un token con el rol nuevo', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        role: 'CLIENT',
        ownedBusiness: null,
      });

      const result = await service.becomeBusinessOwner('u1', businessDto);

      expect(prisma.business.create).toHaveBeenCalledWith({
        data: { ...businessDto, ownerId: 'u1' },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { role: 'BUSINESS_OWNER' },
      });
      expect(jwt.sign).toHaveBeenCalledWith({
        sub: 'u1',
        email: 'ana@test.com',
        role: 'BUSINESS_OWNER',
      });
      expect(result).toEqual({ access_token: 'nuevo-token' });
    });

    it('rechaza a quien ya es dueño', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        role: 'BUSINESS_OWNER',
        ownedBusiness: { id: 'b0' },
      });

      await expect(
        service.becomeBusinessOwner('u1', businessDto),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.business.create).not.toHaveBeenCalled();
    });

    it.each(['EMPLOYEE', 'ADMIN'])('rechaza a un %s', async (role) => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        role,
        ownedBusiness: null,
      });

      await expect(
        service.becomeBusinessOwner('u1', businessDto),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.business.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('rechaza un usuario inexistente', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.becomeBusinessOwner('u1', businessDto),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('traduce la colisión de ownerId (petición duplicada) a Conflict', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        role: 'CLIENT',
        ownedBusiness: null,
      });
      prisma.business.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.becomeBusinessOwner('u1', businessDto),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
});
