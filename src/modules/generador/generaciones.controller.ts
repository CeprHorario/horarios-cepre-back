import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Authorization } from '../auth/decorators/authorization.decorator';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { ClassSessionContextGuard } from '../class-session-records/class-session-context.guard';
import { CrearGeneracionDto } from './generaciones.dto';
import { GeneracionesService } from './generaciones.service';
import { GenerationApprovalService } from './generation-approval.service';

@Controller('generaciones')
@ApiTags('Generaciones')
@UseGuards(ClassSessionContextGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class GeneracionesController {
  constructor(
    private readonly runs: GeneracionesService,
    private readonly approval: GenerationApprovalService,
  ) {}
  @Post()
  @HttpCode(202)
  @Authorization({ adminOnly: true, permission: 'generation.create' })
  @ApiOperation({ summary: 'Encolar una generación sin modificar schedules' })
  crear(@Req() req: AuthenticatedRequest, @Body() body: CrearGeneracionDto) {
    return this.runs.crear(req.user, body);
  }
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @Authorization({ adminOnly: true, permission: 'generation.get' })
  consultar(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.runs.consultar(req.user, id);
  }
  @Post(':id/aprobar')
  @HttpCode(200)
  @Authorization({ adminOnly: true, permission: 'generation.approve' })
  @ApiOperation({
    summary: 'Aprobar y aplicar una propuesta completa de forma atómica',
  })
  aprobar(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approval.aprobar(req.user, id);
  }
}
