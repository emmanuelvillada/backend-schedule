import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ChatService } from './chat.service';
import {
  GetMessagesQueryDto,
  ListConversationsQueryDto,
  SendMessageDto,
} from './dto/chat.dto';
import { GetUser } from 'src/auth/decorators/get-user.decorator';
import { AuthUser } from 'src/auth/types/auth-user.type';

// Todas las rutas requieren sesión (JwtAuthGuard global). Los permisos por
// hilo (cliente del hilo, o dueño/trabajador del negocio) van en el service.
@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('businesses/:businessId/conversation')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  open(@Param('businessId') businessId: string, @GetUser() user: AuthUser) {
    return this.chatService.openConversation(businessId, user);
  }

  @Get('conversations')
  list(@Query() query: ListConversationsQueryDto, @GetUser() user: AuthUser) {
    return this.chatService.listConversations(user, query.as);
  }

  @Get('unread')
  unread(@GetUser() user: AuthUser) {
    return this.chatService.unreadSummary(user);
  }

  @Get('conversations/:id/messages')
  messages(
    @Param('id') id: string,
    @Query() query: GetMessagesQueryDto,
    @GetUser() user: AuthUser,
  ) {
    return this.chatService.getMessages(id, user, query);
  }

  @Post('conversations/:id/messages')
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 30 mensajes por minuto
  send(
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
    @GetUser() user: AuthUser,
  ) {
    return this.chatService.sendMessage(id, user, dto.body);
  }

  @Post('conversations/:id/read')
  read(@Param('id') id: string, @GetUser() user: AuthUser) {
    return this.chatService.markRead(id, user);
  }
}
