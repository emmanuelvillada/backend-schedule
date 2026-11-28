import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import * as bcrypt from 'bcrypt';

const PROFILE_SELECT = {
  id: true,
  email: true,
  name: true,
  phone: true,
  whatsappOptIn: true,
  role: true,
  emailVerified: true,
  isActive: true,
  createdAt: true,
};

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  async create(dto: CreateUserDto) {
    const hashedPassword = await bcrypt.hash(dto.password, 10);

    return this.prisma.user.create({
      data: {
        email: dto.email,
        password: hashedPassword,
        name: dto.name,
        role: dto.role,
      },
    });
  }

  async findAll() {
    return this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });
  }

  async findMe(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: PROFILE_SELECT,
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return user;
  }

  async updateProfile(id: string, dto: UpdateProfileDto) {
    const data: UpdateProfileDto = { ...dto };
    if (data.phone !== undefined) data.phone = data.phone.trim();

    // WhatsApp necesita un teléfono: no se puede activar sin uno y, si el
    // usuario borra su teléfono, se desactiva automáticamente.
    if (data.whatsappOptIn || data.phone === '') {
      const current = await this.prisma.user.findUnique({
        where: { id },
        select: { phone: true },
      });
      const phone = data.phone !== undefined ? data.phone : current?.phone;
      if (!phone) {
        if (data.whatsappOptIn) {
          throw new BadRequestException(
            'Agrega un teléfono para recibir notificaciones por WhatsApp',
          );
        }
        data.whatsappOptIn = false;
      }
    }

    return this.prisma.user.update({
      where: { id },
      data: { ...data, phone: data.phone === '' ? null : data.phone },
      select: PROFILE_SELECT,
    });
  }

  async changePassword(id: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const valid = await bcrypt.compare(dto.currentPassword, user.password);
    if (!valid) {
      throw new UnauthorizedException('La contraseña actual es incorrecta');
    }

    const hashedPassword = await bcrypt.hash(dto.newPassword, 10);
    await this.prisma.user.update({
      where: { id },
      data: { password: hashedPassword },
    });

    return { message: 'Contraseña actualizada correctamente' };
  }
}
