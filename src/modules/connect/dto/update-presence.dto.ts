import { IsEnum } from 'class-validator';
import { ChatPresenceVisibility } from '../../../../generated/prisma/enums.js';

export class UpdatePresenceDto {
  /**
   * Only the durable visibility preference is writable here. ONLINE/AWAY/OFFLINE
   * is CONNECT-B3 state and is never simulated by a REST write.
   */
  @IsEnum(ChatPresenceVisibility)
  visibility!: ChatPresenceVisibility;
}
