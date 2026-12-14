import { Module } from '@nestjs/common';
import { PrismaModule } from '@database/prisma/prisma.module';
import { InstanciaService } from './instancia.service';

@Module({
  imports: [PrismaModule],
  providers: [InstanciaService],
  exports: [InstanciaService],
})
export class GeneradorModule {}
